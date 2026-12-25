package discussions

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

func TestDiscussionsIntegration(t *testing.T) {
	database, dsn := openTestDB(t)
	ctx := context.Background()

	ownerID := "disc-owner"
	friendID := "disc-friend"
	outsiderID := "disc-outsider"
	spaceID := uuid.New()
	bookID := uuid.New()
	editionID := uuid.New()
	chapterID := uuid.New()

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
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name) VALUES ($1,'Owner'),($2,'Friend'),($3,'Outsider')`, ownerID, friendID, outsiderID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1,'Club',$2)`, spaceID, ownerID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress) VALUES ($1,$2,true,true,true,true,true,true),($1,$3,false,false,false,false,false,true)`, spaceID, ownerID, friendID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.books (space_id, id, title, author, norm_title, norm_author, created_by) VALUES ($1,$2,'Dune','Frank Herbert','dune','frank herbert',$3)`, spaceID, bookID, ownerID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.editions (space_id, book_id, id, label, toc_source) VALUES ($1,$2,$3,'HC','manual')`, spaceID, bookID, editionID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (edition_id, id, title, position) VALUES ($1,$2,'Chapter 1',0)`, editionID, chapterID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	owner := testHandler(database, ownerID)
	friend := testHandler(database, friendID)
	outsider := testHandler(database, outsiderID)
	base := fmt.Sprintf("/api/v1/spaces/%s/books/%s", spaceID, bookID)

	// Outsider gets 404.
	if rec := doJSON(outsider, http.MethodGet, base+"/discussions", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider GET = %d, want 404", rec.Code)
	}

	// Owner creates a chapter comment.
	rec := doJSON(owner, http.MethodPost, fmt.Sprintf("%s/editions/%s/chapters/%s/comments", base, editionID, chapterID), `{"body":"What an opening!"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST comment = %d: %s", rec.Code, rec.Body.String())
	}
	var comment ChapterComment
	if err := json.Unmarshal(rec.Body.Bytes(), &comment); err != nil {
		t.Fatal(err)
	}

	// Friend toggles reaction on and off.
	rec = doJSON(friend, http.MethodPut, fmt.Sprintf("%s/comments/%s/reactions", base, comment.ID), `{"emoji":"lightbulb"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT reaction = %d: %s", rec.Code, rec.Body.String())
	}
	var rx []ReactionSummary
	if err := json.Unmarshal(rec.Body.Bytes(), &rx); err != nil {
		t.Fatal(err)
	}
	if len(rx) != 1 || rx[0].Emoji != "lightbulb" || rx[0].Count != 1 || !rx[0].Mine {
		t.Fatalf("unexpected reaction summary: %+v", rx)
	}

	// Owner creates a private note and a shared highlight.
	rec = doJSON(owner, http.MethodPost, base+"/notes", `{"kind":"note","body":"Private thought","is_shared":false}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST private note = %d: %s", rec.Code, rec.Body.String())
	}
	var privNote ReadingNote
	if err := json.Unmarshal(rec.Body.Bytes(), &privNote); err != nil {
		t.Fatal(err)
	}
	rec = doJSON(owner, http.MethodPost, base+"/notes", `{"kind":"highlight","body":"Iconic line","quote":"Fear is the mind-killer.","page_number":12,"is_shared":true}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST shared highlight = %d: %s", rec.Code, rec.Body.String())
	}

	// Friend sees comment count, comment with reaction, and ONLY the shared highlight (not private note).
	rec = doJSON(friend, http.MethodGet, base+"/discussions", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("friend GET discussions = %d: %s", rec.Code, rec.Body.String())
	}
	var disc BookDiscussions
	if err := json.Unmarshal(rec.Body.Bytes(), &disc); err != nil {
		t.Fatal(err)
	}
	if disc.CommentCounts[chapterID.String()] != 1 || len(disc.Comments) != 1 || len(disc.Notes) != 1 || disc.Notes[0].Kind != "highlight" {
		t.Fatalf("unexpected friend view: %+v", disc)
	}

	// Friend cannot delete owner's comment or private note.
	if rec := doJSON(friend, http.MethodDelete, fmt.Sprintf("%s/comments/%s", base, comment.ID), ""); rec.Code != http.StatusForbidden {
		t.Fatalf("friend DELETE comment = %d, want 403", rec.Code)
	}
	if rec := doJSON(friend, http.MethodDelete, fmt.Sprintf("%s/notes/%s", base, privNote.ID), ""); rec.Code != http.StatusForbidden {
		t.Fatalf("friend DELETE private note = %d, want 403", rec.Code)
	}

	// Author toggles note visibility to shared, then deletes comment.
	if rec := doJSON(owner, http.MethodPatch, fmt.Sprintf("%s/notes/%s", base, privNote.ID), `{"is_shared":true}`); rec.Code != http.StatusOK {
		t.Fatalf("owner PATCH note = %d", rec.Code)
	}
	if rec := doJSON(owner, http.MethodDelete, fmt.Sprintf("%s/comments/%s", base, comment.ID), ""); rec.Code != http.StatusNoContent {
		t.Fatalf("owner DELETE comment = %d", rec.Code)
	}
}
