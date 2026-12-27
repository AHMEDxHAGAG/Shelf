package goals

import (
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

func TestComputeStreakDays(t *testing.T) {
	today := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	days := []time.Time{
		today,
		today.AddDate(0, 0, -1),
		today.AddDate(0, 0, -1), // duplicate same day
		today.AddDate(0, 0, -2),
		today.AddDate(0, 0, -4), // gap
	}
	if got := computeStreakDays(days, today); got != 3 {
		t.Fatalf("computeStreakDays = %d, want 3", got)
	}
	if got := computeStreakDays([]time.Time{today.AddDate(0, 0, -1)}, today); got != 1 {
		t.Fatalf("yesterday-only streak = %d, want 1", got)
	}
	if got := computeStreakDays([]time.Time{today.AddDate(0, 0, -2)}, today); got != 0 {
		t.Fatalf("stale streak = %d, want 0", got)
	}
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func openTestDB(t *testing.T) (*db.DB, string) {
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
			t.Fatalf("apply %s: %v", f.Name(), err)
		}
	}
	t.Cleanup(func() {
		_, _ = database.Exec(context.Background(), `DROP SCHEMA IF EXISTS shelf CASCADE`)
		_, _ = database.Exec(context.Background(), `DROP TABLE IF EXISTS public.shelf_schema_migrations`)
		database.Close()
	})
	return database, dsn
}

func testHandler(database *db.DB, userID string) http.Handler {
	mux := http.NewServeMux()
	router := &policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	Register(router, database)
	authed := auth.Authenticate(staticVerifier{}, mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Authorization", "Bearer "+userID)
		authed.ServeHTTP(w, r)
	})
}

func doJSON(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, path, nil)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestGoalsAndRereadsIntegration(t *testing.T) {
	database, dsn := openTestDB(t)
	ctx := context.Background()

	userID := "goal-reader"
	otherID := "goal-other"
	spaceID := uuid.New()
	bookID := uuid.New()

	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name) VALUES ($1,'Reader'),($2,'Other')`, userID, otherID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1,'Club',$2)`, spaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress) VALUES ($1,$2,true,true,true,true,true,true)`, spaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.books (space_id, id, title, author, norm_title, norm_author, created_by) VALUES ($1,$2,'Dune','Frank Herbert','dune','frank herbert',$3)`, spaceID, bookID, userID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	me := testHandler(database, userID)
	other := testHandler(database, otherID)

	// Set yearly goal.
	if rec := doJSON(me, http.MethodPut, "/api/v1/me/reading-goals/2026", `{"target_books":24}`); rec.Code != http.StatusOK {
		t.Fatalf("PUT goal = %d: %s", rec.Code, rec.Body.String())
	}

	// Non-member cannot log a run for another space.
	runPayload := `{"space_id":"` + spaceID.String() + `","book_id":"` + bookID.String() + `","started_at":"2026-01-01","finished_at":"2026-01-12"}`
	if rec := doJSON(other, http.MethodPost, "/api/v1/me/reading-runs", runPayload); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider POST run = %d, want 404", rec.Code)
	}

	// Log initial read and a re-read in 2026.
	rec1 := doJSON(me, http.MethodPost, "/api/v1/me/reading-runs", runPayload)
	if rec1.Code != http.StatusCreated {
		t.Fatalf("POST run 1 = %d: %s", rec1.Code, rec1.Body.String())
	}
	var run1 ReadingRun
	if err := json.Unmarshal(rec1.Body.Bytes(), &run1); err != nil {
		t.Fatal(err)
	}
	rec2 := doJSON(me, http.MethodPost, "/api/v1/me/reading-runs", `{"space_id":"`+spaceID.String()+`","book_id":"`+bookID.String()+`","started_at":"2026-06-01","finished_at":"2026-06-10"}`)
	if rec2.Code != http.StatusCreated {
		t.Fatalf("POST run 2 = %d: %s", rec2.Code, rec2.Body.String())
	}

	// Reject invalid date order.
	if rec := doJSON(me, http.MethodPatch, "/api/v1/me/reading-runs/"+run1.ID.String(), `{"started_at":"2026-02-01","finished_at":"2026-01-01"}`); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid PATCH run = %d, want 422", rec.Code)
	}

	// Partial PATCH preserves omitted started_at and validates merged date order (#181).
	if rec := doJSON(me, http.MethodPatch, "/api/v1/me/reading-runs/"+run1.ID.String(), `{"finished_at":"2025-12-31"}`); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("partial PATCH before existing started_at = %d, want 422", rec.Code)
	}
	patchRec := doJSON(me, http.MethodPatch, "/api/v1/me/reading-runs/"+run1.ID.String(), `{"finished_at":"2026-01-20"}`)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("partial PATCH finished_at = %d: %s", patchRec.Code, patchRec.Body.String())
	}
	var patched ReadingRun
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patched); err != nil {
		t.Fatal(err)
	}
	if patched.StartedAt == nil || *patched.StartedAt != "2026-01-01" || patched.FinishedAt == nil || *patched.FinishedAt != "2026-01-20" {
		t.Fatalf("partial PATCH lost omitted field: %+v", patched)
	}

	// Unsynced user gets 404 (not 500 FK violation) on PUT goal (#181).
	ghost := testHandler(database, "unsynced-profile-user")
	if rec := doJSON(ghost, http.MethodPut, "/api/v1/me/reading-goals/2026", `{"target_books":12}`); rec.Code != http.StatusNotFound {
		t.Fatalf("unsynced PUT goal = %d, want 404: %s", rec.Code, rec.Body.String())
	}

	// Summary shows target 24, 2 finished reads (re-read counted), Jan=1, Jun=1.
	sumRec := doJSON(me, http.MethodGet, "/api/v1/me/reading-goals?year=2026", "")
	if sumRec.Code != http.StatusOK {
		t.Fatalf("GET summary = %d: %s", sumRec.Code, sumRec.Body.String())
	}
	var summary GoalsSummary
	if err := json.Unmarshal(sumRec.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.TargetBooks == nil || *summary.TargetBooks != 24 || summary.FinishedThisYear != 2 || len(summary.Runs) != 2 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	if summary.MonthlyCounts[0].Count != 1 || summary.MonthlyCounts[5].Count != 1 {
		t.Fatalf("unexpected monthly counts: %+v", summary.MonthlyCounts)
	}

	// Trashed books and left spaces are excluded from goals summary (#181).
	if _, err := database.Exec(ctx, `UPDATE shelf.books SET deleted_at = now(), deleted_by = $3 WHERE space_id = $1 AND id = $2`, spaceID, bookID, userID); err != nil {
		t.Fatal(err)
	}
	trashedSumRec := doJSON(me, http.MethodGet, "/api/v1/me/reading-goals?year=2026", "")
	if trashedSumRec.Code != http.StatusOK {
		t.Fatalf("GET summary after trash = %d: %s", trashedSumRec.Code, trashedSumRec.Body.String())
	}
	var trashedSummary GoalsSummary
	if err := json.Unmarshal(trashedSumRec.Body.Bytes(), &trashedSummary); err != nil {
		t.Fatal(err)
	}
	if trashedSummary.FinishedThisYear != 0 || len(trashedSummary.Runs) != 0 {
		t.Fatalf("trashed book leaked into goals summary: %+v", trashedSummary)
	}
	if _, err := database.Exec(ctx, `UPDATE shelf.books SET deleted_at = NULL, deleted_by = NULL WHERE space_id = $1 AND id = $2`, spaceID, bookID); err != nil {
		t.Fatal(err)
	}
	swap, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer swap.Rollback(ctx)
	if _, err := swap.Exec(ctx, `UPDATE shelf.members SET is_owner = false, left_at = now() WHERE space_id = $1 AND user_id = $2`, spaceID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := swap.Exec(ctx, `
		INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress)
		VALUES ($1,$2,true,true,true,true,true,true)`, spaceID, otherID); err != nil {
		t.Fatal(err)
	}
	if _, err := swap.Exec(ctx, `UPDATE shelf.spaces SET owner_witness = $2 WHERE id = $1`, spaceID, otherID); err != nil {
		t.Fatal(err)
	}
	if err := swap.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	leftSumRec := doJSON(me, http.MethodGet, "/api/v1/me/reading-goals?year=2026", "")
	if leftSumRec.Code != http.StatusOK {
		t.Fatalf("GET summary after leaving space = %d: %s", leftSumRec.Code, leftSumRec.Body.String())
	}
	var leftSummary GoalsSummary
	if err := json.Unmarshal(leftSumRec.Body.Bytes(), &leftSummary); err != nil {
		t.Fatal(err)
	}
	if leftSummary.FinishedThisYear != 0 || len(leftSummary.Runs) != 0 {
		t.Fatalf("left space leaked into goals summary: %+v", leftSummary)
	}

	// Delete run and goal.
	if rec := doJSON(me, http.MethodDelete, "/api/v1/me/reading-runs/"+run1.ID.String(), ""); rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE run = %d", rec.Code)
	}
	if rec := doJSON(me, http.MethodDelete, "/api/v1/me/reading-goals/2026", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE goal = %d", rec.Code)
	}
}
