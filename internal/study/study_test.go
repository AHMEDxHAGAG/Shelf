package study

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func openTestDB(t *testing.T) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_DATABASE_URL to an empty local PostgreSQL database")
	}
	ctx := context.Background()
	database, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		database.Close()
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	_, _ = conn.Exec(ctx, `DROP SCHEMA IF EXISTS shelf CASCADE`)
	_, _ = conn.Exec(ctx, `DROP TABLE IF EXISTS public.shelf_schema_migrations`)
	files, err := migrations.Migrations.ReadDir("migrations")
	if err != nil {
		database.Close()
		t.Fatal(err)
	}
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".up.sql") {
			continue
		}
		sqlBytes, err := migrations.Migrations.ReadFile("migrations/" + f.Name())
		if err != nil {
			database.Close()
			t.Fatal(err)
		}
		if _, err := conn.Exec(ctx, string(sqlBytes)); err != nil {
			database.Close()
			t.Fatalf("%s: %v", f.Name(), err)
		}
	}
	t.Cleanup(database.Close)
	return database
}

func newTestHandler(database *db.DB) http.Handler {
	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	Register(router, database)
	return auth.Authenticate(staticVerifier{}, mux)
}

func doReq(t *testing.T, handler http.Handler, method, path, user string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Authorization", "Bearer "+user)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func seedProfilesAndSpace(t *testing.T, database *db.DB) uuid.UUID {
	t.Helper()
	spaceID := uuid.New()
	err := database.Transaction(context.Background(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO shelf.profiles (id, display_name, avatar_url) VALUES
			('user_alice', 'Alice Reader', 'https://example.com/a.png'),
			('user_bob', 'Bob Scholar', NULL),
			('user_outsider', 'Outsider', NULL)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SET CONSTRAINTS shelf.active_owner DEFERRED`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Study Club', 'user_alice')`, spaceID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress) VALUES
			($1, 'user_alice', true, true, true, true, true, true),
			($1, 'user_bob', false, false, false, false, false, true)`, spaceID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return spaceID
}

func TestStudyLifecycleAndReloadProofTime(t *testing.T) {
	database := openTestDB(t)
	spaceID := seedProfilesAndSpace(t, database)
	handler := newTestHandler(database)

	// 1. Initially no active session, share_study_time defaults to false (opt-in privacy)
	rec := doReq(t, handler, http.MethodGet, "/api/v1/study/active", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /study/active status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var active ActiveResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &active); err != nil {
		t.Fatal(err)
	}
	if active.Session != nil || active.ShareStudyTime {
		t.Fatalf("unexpected initial active response: %+v", active)
	}

	// 2. Start named session
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions", "user_alice", map[string]any{
		"label":    "Chapter 1 - Deep Dive",
		"space_id": spaceID,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST /study/sessions status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var started Session
	if err := json.Unmarshal(rec.Body.Bytes(), &started); err != nil {
		t.Fatal(err)
	}
	if started.Status != "running" || started.Label != "Chapter 1 - Deep Dive" || started.LastResumedAt == nil {
		t.Fatalf("unexpected started session: %+v", started)
	}

	// 3. Single active session enforcement -> 409 Conflict
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions", "user_alice", map[string]any{
		"label": "Second session",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("second session status = %d, want 409, body = %s", rec.Code, rec.Body.String())
	}

	// Backdate last_resumed_at by 125 seconds to test reload-proof elapsed math
	err := database.Transaction(context.Background(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE shelf.study_sessions SET last_resumed_at = NOW() - INTERVAL '125 seconds' WHERE id = $1`, started.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// 4. GET /study/active computes live elapsed_seconds >= 125
	rec = doReq(t, handler, http.MethodGet, "/api/v1/study/active", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /study/active status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &active); err != nil {
		t.Fatal(err)
	}
	if active.Session == nil || active.Session.ElapsedSeconds < 125 {
		t.Fatalf("expected live elapsed_seconds >= 125, got %+v", active.Session)
	}

	// 5. Pause accumulates seconds and clears last_resumed_at
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions/"+started.ID.String()+"/pause", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /pause status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var paused Session
	if err := json.Unmarshal(rec.Body.Bytes(), &paused); err != nil {
		t.Fatal(err)
	}
	if paused.Status != "paused" || paused.LastResumedAt != nil || paused.AccumulatedSeconds < 125 {
		t.Fatalf("unexpected paused session: %+v", paused)
	}

	// Still cannot start a second session while paused
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions", "user_alice", map[string]any{
		"label": "Another while paused",
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("start while paused status = %d, want 409", rec.Code)
	}

	// 6. Resume sets status=running and last_resumed_at != nil
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions/"+started.ID.String()+"/resume", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /resume status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resumed Session
	if err := json.Unmarshal(rec.Body.Bytes(), &resumed); err != nil {
		t.Fatal(err)
	}
	if resumed.Status != "running" || resumed.LastResumedAt == nil {
		t.Fatalf("unexpected resumed session: %+v", resumed)
	}

	// 7. Finish completes session
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions/"+started.ID.String()+"/finish", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /finish status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var finished Session
	if err := json.Unmarshal(rec.Body.Bytes(), &finished); err != nil {
		t.Fatal(err)
	}
	if finished.Status != "completed" || finished.LastResumedAt != nil || finished.AccumulatedSeconds < 125 {
		t.Fatalf("unexpected finished session: %+v", finished)
	}

	// 8. Personal history includes completed session with private label
	rec = doReq(t, handler, http.MethodGet, "/api/v1/study/sessions", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /study/sessions status = %d", rec.Code)
	}
	var history SessionsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &history); err != nil {
		t.Fatal(err)
	}
	if len(history.Sessions) != 1 || history.Sessions[0].Label != "Chapter 1 - Deep Dive" {
		t.Fatalf("unexpected history: %+v", history.Sessions)
	}

	// 9. Deleting another user's session returns 404; owner can delete completed and discard active sessions
	rec = doReq(t, handler, http.MethodDelete, "/api/v1/study/sessions/"+finished.ID.String(), "user_bob", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("DELETE other user session status = %d, want 404", rec.Code)
	}
	rec = doReq(t, handler, http.MethodDelete, "/api/v1/study/sessions/"+finished.ID.String(), "user_alice", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE own completed session status = %d, want 204, body = %s", rec.Code, rec.Body.String())
	}

	// Start and discard a forgotten active session
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions", "user_alice", map[string]any{
		"label":    "Forgotten timer",
		"space_id": spaceID,
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("start forgotten session status = %d", rec.Code)
	}
	var forgotten Session
	if err := json.Unmarshal(rec.Body.Bytes(), &forgotten); err != nil {
		t.Fatal(err)
	}
	rec = doReq(t, handler, http.MethodDelete, "/api/v1/study/sessions/"+forgotten.ID.String(), "user_alice", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE active session status = %d, want 204", rec.Code)
	}
	rec = doReq(t, handler, http.MethodGet, "/api/v1/study/active", "user_alice", nil)
	if err := json.Unmarshal(rec.Body.Bytes(), &active); err != nil {
		t.Fatal(err)
	}
	if active.Session != nil {
		t.Fatalf("expected no active session after discard, got %+v", active.Session)
	}
}

func TestSpaceLeaderboardPrivacyAndZeroLabelLeakage(t *testing.T) {
	database := openTestDB(t)
	spaceID := seedProfilesAndSpace(t, database)
	handler := newTestHandler(database)

	otherSpaceID := uuid.New()
	now := time.Now().UTC()
	err := database.Transaction(context.Background(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SET CONSTRAINTS shelf.active_owner DEFERRED`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Other Space', 'user_alice')`, otherSpaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress) VALUES ($1, 'user_alice', true, true, true, true, true, true)`, otherSpaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET share_study_time = true WHERE id IN ('user_alice', 'user_bob')`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO shelf.study_sessions (user_id, space_id, label, status, accumulated_seconds, updated_at) VALUES
			('user_alice', $1, 'SECRET_ALICE_LABEL', 'completed', 3600, $2),
			('user_alice', $4, 'OTHER_SPACE_PRIVATE_LABEL', 'completed', 9999, $2),
			('user_bob', $1, 'SECRET_BOB_LABEL', 'completed', 5400, $2),
			('user_bob', $1, 'OLD_BOB_LABEL', 'completed', 1800, $3)`,
			spaceID, now, now.Add(-14*24*time.Hour), otherSpaceID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// Outsider cannot view leaderboard (404 Unavailable per Shelf membership policy)
	rec := doReq(t, handler, http.MethodGet, "/api/v1/spaces/"+spaceID.String()+"/study-leaderboard", "user_outsider", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("outsider leaderboard status = %d, want 404", rec.Code)
	}

	// Member views all-time leaderboard: Bob (7200) #1, Alice (3600) #2
	rec = doReq(t, handler, http.MethodGet, "/api/v1/spaces/"+spaceID.String()+"/study-leaderboard", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("leaderboard status = %d, body = %s", rec.Code, rec.Body.String())
	}
	rawBody := rec.Body.String()
	if strings.Contains(rawBody, "SECRET_ALICE_LABEL") || strings.Contains(rawBody, "SECRET_BOB_LABEL") {
		t.Fatalf("leaderboard leaked private session label: %s", rawBody)
	}

	// Verify exact JSON keys on leaderboard entries
	var rawMap struct {
		Entries []map[string]any `json:"entries"`
	}
	if err := json.Unmarshal([]byte(rawBody), &rawMap); err != nil {
		t.Fatal(err)
	}
	if len(rawMap.Entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(rawMap.Entries))
	}
	for _, entry := range rawMap.Entries {
		if len(entry) != 5 {
			t.Fatalf("expected strictly 5 fields in leaderboard entry, got %v", entry)
		}
		for _, k := range []string{"user_id", "display_name", "avatar_url", "total_seconds", "rank"} {
			if _, ok := entry[k]; !ok {
				t.Fatalf("missing key %q in leaderboard entry %v", k, entry)
			}
		}
	}

	var lb LeaderboardResponse
	if err := json.Unmarshal([]byte(rawBody), &lb); err != nil {
		t.Fatal(err)
	}
	if lb.Entries[0].UserID != "user_bob" || lb.Entries[0].TotalSeconds != 7200 || lb.Entries[0].Rank != 1 {
		t.Fatalf("unexpected rank 1: %+v", lb.Entries[0])
	}
	if lb.Entries[1].UserID != "user_alice" || lb.Entries[1].TotalSeconds != 3600 || lb.Entries[1].Rank != 2 {
		t.Fatalf("unexpected rank 2: %+v", lb.Entries[1])
	}

	// Period=week excludes Bob's 14-day-old session (Bob 5400, Alice 3600)
	rec = doReq(t, handler, http.MethodGet, "/api/v1/spaces/"+spaceID.String()+"/study-leaderboard?period=week", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("week leaderboard status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &lb); err != nil {
		t.Fatal(err)
	}
	if lb.Entries[0].TotalSeconds != 5400 {
		t.Fatalf("expected week total 5400 for Bob, got %d", lb.Entries[0].TotalSeconds)
	}

	// Bob opts out -> disappears from leaderboard
	rec = doReq(t, handler, http.MethodPatch, "/api/v1/study/privacy", "user_bob", map[string]any{
		"share_study_time": false,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH /study/privacy status = %d, body = %s", rec.Code, rec.Body.String())
	}

	rec = doReq(t, handler, http.MethodGet, "/api/v1/spaces/"+spaceID.String()+"/study-leaderboard", "user_alice", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("leaderboard after opt-out status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &lb); err != nil {
		t.Fatal(err)
	}
	if len(lb.Entries) != 1 || lb.Entries[0].UserID != "user_alice" {
		t.Fatalf("expected only Alice after Bob opted out, got %+v", lb.Entries)
	}

	// Unsynced user gets 404 (not 500 FK violation) when starting a study session (#181).
	rec = doReq(t, handler, http.MethodPost, "/api/v1/study/sessions", "user_unsynced_profile", map[string]any{
		"label": "Focus",
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unsynced startSession status = %d, want 404: %s", rec.Code, rec.Body.String())
	}
}
