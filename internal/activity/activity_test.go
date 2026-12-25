package activity

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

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

func openTestDB(t *testing.T) (*db.DB, string) {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_DATABASE_URL to an empty local PostgreSQL database")
	}
	ctx := context.Background()
	database, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		database.Close()
		t.Fatalf("connect test db: %v", err)
	}
	defer conn.Close(ctx)

	_, _ = conn.Exec(ctx, `DROP SCHEMA IF EXISTS shelf CASCADE`)
	_, _ = conn.Exec(ctx, `DROP TABLE IF EXISTS public.shelf_schema_migrations`)

	files, err := migrations.Migrations.ReadDir("migrations")
	if err != nil {
		database.Close()
		t.Fatalf("read migrations: %v", err)
	}
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".up.sql") {
			continue
		}
		sqlBytes, err := migrations.Migrations.ReadFile("migrations/" + f.Name())
		if err != nil {
			database.Close()
			t.Fatalf("read %s: %v", f.Name(), err)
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

func get(t *testing.T, handler http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestActivityIntegration(t *testing.T) {
	database, dsn := openTestDB(t)
	ctx := context.Background()

	ownerID := "act-owner"
	friendID := "act-friend"
	formerID := "act-former"
	outsiderID := "act-outsider"
	spaceID := uuid.New()
	otherSpaceID := uuid.New()
	liveBookID := uuid.New()
	deletedBookID := uuid.New()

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
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.profiles (id, display_name) VALUES
			($1, 'Owner'), ($2, 'Friend'), ($3, 'Former'), ($4, 'Outsider')`,
		ownerID, friendID, formerID, outsiderID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Main Circle', $2), ($3, 'Other Circle', $2)`, spaceID, ownerID, otherSpaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress, left_at) VALUES
			($1, $2, true, true, true, true, true, true, NULL),
			($1, $3, false, false, false, false, false, true, NULL),
			($1, $4, false, false, false, false, false, true, now()),
			($5, $2, true, true, true, true, true, true, NULL)`,
		spaceID, ownerID, friendID, formerID, otherSpaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.books (space_id, id, title, author, norm_title, norm_author, created_by, deleted_at, deleted_by) VALUES
			($1, $2, 'Solaris', 'Stanislaw Lem', 'solaris', 'stanislaw lem', $4, NULL, NULL),
			($1, $3, 'Hidden Deleted', 'Ghost', 'hidden deleted', 'ghost', $4, now(), $4)`,
		spaceID, liveBookID, deletedBookID, ownerID); err != nil {
		t.Fatal(err)
	}
	if err := Record(ctx, tx, Event{SpaceID: spaceID, ActorID: ownerID, BookID: &liveBookID, Kind: KindBookAdded}); err != nil {
		t.Fatal(err)
	}
	if err := Record(ctx, tx, Event{SpaceID: spaceID, ActorID: friendID, Kind: KindMemberJoined}); err != nil {
		t.Fatal(err)
	}
	if err := Record(ctx, tx, Event{SpaceID: spaceID, ActorID: ownerID, BookID: &deletedBookID, Kind: KindBookAdded}); err != nil {
		t.Fatal(err)
	}
	if err := Record(ctx, tx, Event{
		SpaceID: spaceID, ActorID: friendID, BookID: &liveBookID, Kind: KindChapterMilestone,
		Payload: map[string]any{"done": 5, "total": 10, "percent": 50, "milestone": 50},
	}); err != nil {
		t.Fatal(err)
	}
	if err := Record(ctx, tx, Event{SpaceID: spaceID, ActorID: friendID, BookID: &liveBookID, Kind: KindBookFinished}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	base := fmt.Sprintf("/api/v1/spaces/%s/activity", spaceID)

	// Outsider and former member receive 404 (not leaking space existence).
	if rec := get(t, testHandler(database, outsiderID), base); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider GET = %d, want 404", rec.Code)
	}
	if rec := get(t, testHandler(database, formerID), base); rec.Code != http.StatusNotFound {
		t.Fatalf("former member GET = %d, want 404", rec.Code)
	}

	// Paginate limit=2: 4 visible events (deleted book event excluded).
	ownerHandler := testHandler(database, ownerID)
	rec1 := get(t, ownerHandler, base+"?limit=2")
	if rec1.Code != http.StatusOK {
		t.Fatalf("page 1 GET = %d: %s", rec1.Code, rec1.Body.String())
	}
	var p1 Page
	if err := json.Unmarshal(rec1.Body.Bytes(), &p1); err != nil {
		t.Fatal(err)
	}
	if len(p1.Items) != 2 || p1.Next == nil {
		t.Fatalf("unexpected page 1: len=%d next=%v", len(p1.Items), p1.Next)
	}
	if p1.Items[0].Kind != KindBookFinished || p1.Items[1].Kind != KindChapterMilestone {
		t.Fatalf("unexpected page 1 order: %+v", p1.Items)
	}

	// Cursor from spaceID must not be accepted on otherSpaceID.
	otherBase := fmt.Sprintf("/api/v1/spaces/%s/activity", otherSpaceID)
	if rec := get(t, ownerHandler, otherBase+"?cursor="+*p1.Next); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("cross-space cursor GET = %d, want 422 (%s)", rec.Code, rec.Body.String())
	}

	// Fetch page 2.
	rec2 := get(t, ownerHandler, base+"?limit=2&cursor="+*p1.Next)
	if rec2.Code != http.StatusOK {
		t.Fatalf("page 2 GET = %d: %s", rec2.Code, rec2.Body.String())
	}
	var p2 Page
	if err := json.Unmarshal(rec2.Body.Bytes(), &p2); err != nil {
		t.Fatal(err)
	}
	if len(p2.Items) != 2 || p2.Next != nil {
		t.Fatalf("unexpected page 2: len=%d next=%v", len(p2.Items), p2.Next)
	}
	if p2.Items[0].Kind != KindMemberJoined || p2.Items[1].Kind != KindBookAdded {
		t.Fatalf("unexpected page 2 order: %+v", p2.Items)
	}
	for _, item := range append(p1.Items, p2.Items...) {
		if item.BookID != nil && *item.BookID == deletedBookID {
			t.Fatal("deleted book activity leaked")
		}
	}
}
