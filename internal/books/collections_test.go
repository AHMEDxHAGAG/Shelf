package books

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

func TestNormalizeTagsAndSeries(t *testing.T) {
	tags, ok := normalizeTags([]string{" Sci-Fi ", "classic", "sci-fi", " Space Opera "})
	if !ok {
		t.Fatal("expected tags to normalize cleanly")
	}
	if len(tags) != 3 || tags[0] != "Sci-Fi" || tags[1] != "classic" || tags[2] != "Space Opera" {
		t.Fatalf("unexpected tags: %v", tags)
	}
	if _, ok := normalizeTags([]string{"  "}); ok {
		t.Fatal("expected blank tag to be rejected")
	}
	tooMany := make([]string, maxTagsPerBook+1)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("tag-%d", i)
	}
	if _, ok := normalizeTags(tooMany); ok {
		t.Fatal("expected too many tags to be rejected")
	}
	num := 1.5
	if !validSeriesNumber(&num) {
		t.Fatal("expected 1.5 to be valid")
	}
	zero := 0.0
	if validSeriesNumber(&zero) {
		t.Fatal("expected 0 to be invalid")
	}
	badPrecision := 1.234
	if validSeriesNumber(&badPrecision) {
		t.Fatal("expected 3 decimals to be invalid")
	}
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func openCollectionsTestDB(t *testing.T) (*db.DB, string) {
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

func testCollectionsHandler(database *db.DB, userID string) http.Handler {
	mux := http.NewServeMux()
	router := &policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	Register(router, database)
	authed := auth.Authenticate(staticVerifier{}, mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Authorization", "Bearer "+userID)
		authed.ServeHTTP(w, r)
	})
}

func doReq(handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, path, nil)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestCollectionsAndBookMetadataIntegration(t *testing.T) {
	database, dsn := openCollectionsTestDB(t)
	ctx := context.Background()

	editorID := "col-editor"
	viewerID := "col-viewer"
	outsiderID := "col-outsider"
	spaceID := uuid.New()
	bookID := uuid.New()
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
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name) VALUES ($1,'Editor'),($2,'Viewer'),($3,'Outsider')`, editorID, viewerID, outsiderID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1,'Club',$2)`, spaceID, editorID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress) VALUES ($1,$2,true,true,true,true,true,true),($1,$3,false,false,false,false,false,true)`, spaceID, editorID, viewerID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.books (space_id, id, title, author, norm_title, norm_author, created_by, deleted_at, deleted_by) VALUES ($1,$2,'Dune','Frank Herbert','dune','frank herbert',$4,NULL,NULL),($1,$3,'Old','Ghost','old','ghost',$4,now(),$4)`, spaceID, bookID, deletedBookID, editorID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	editor := testCollectionsHandler(database, editorID)
	viewer := testCollectionsHandler(database, viewerID)
	outsider := testCollectionsHandler(database, outsiderID)
	base := fmt.Sprintf("/api/v1/spaces/%s/collections", spaceID)
	bookPath := fmt.Sprintf("/api/v1/spaces/%s/books/%s", spaceID, bookID)

	// Update tags and series metadata via PATCH.
	rec := doReq(editor, http.MethodPatch, bookPath, `{"version":"1","fields":{"tags":["Sci-Fi","Classic","sci-fi"],"series_name":"Dune Chronicles","series_number":1}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH book = %d: %s", rec.Code, rec.Body.String())
	}
	var updated Book
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if len(updated.Tags) != 2 || updated.Tags[0] != "Sci-Fi" || updated.SeriesName == nil || *updated.SeriesName != "Dune Chronicles" || updated.SeriesNumber == nil || *updated.SeriesNumber != 1 {
		t.Fatalf("unexpected updated metadata: %+v", updated)
	}

	// Non-editor cannot create collection; outsider gets 404.
	if rec := doReq(viewer, http.MethodPost, base, `{"name":"Favorites"}`); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer POST collection = %d, want 403", rec.Code)
	}
	if rec := doReq(outsider, http.MethodGet, base, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider GET collections = %d, want 404", rec.Code)
	}

	// Create collection and test case-insensitive duplicate rejection.
	rec = doReq(editor, http.MethodPost, base, `{"name":"2026 Book Club","description":"Monthly picks"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST collection = %d: %s", rec.Code, rec.Body.String())
	}
	var col Collection
	if err := json.Unmarshal(rec.Body.Bytes(), &col); err != nil {
		t.Fatal(err)
	}
	if rec := doReq(editor, http.MethodPost, base, `{"name":"2026 book club"}`); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate POST = %d, want 409", rec.Code)
	}

	// Add live book, reject deleted book.
	if rec := doReq(editor, http.MethodPut, fmt.Sprintf("%s/%s/books/%s", base, col.ID, bookID), ""); rec.Code != http.StatusNoContent {
		t.Fatalf("PUT book into collection = %d", rec.Code)
	}
	if rec := doReq(editor, http.MethodPut, fmt.Sprintf("%s/%s/books/%s", base, col.ID, deletedBookID), ""); rec.Code != http.StatusNotFound {
		t.Fatalf("PUT deleted book = %d, want 404", rec.Code)
	}

	// Viewer sees collection with live book ID.
	rec = doReq(viewer, http.MethodGet, base, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("viewer GET = %d: %s", rec.Code, rec.Body.String())
	}
	var items []Collection
	if err := json.Unmarshal(rec.Body.Bytes(), &items); err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].BookCount != 1 || items[0].BookIDs[0] != bookID {
		t.Fatalf("unexpected listed collections: %+v", items)
	}

	// Rename, remove book, and delete collection.
	if rec := doReq(editor, http.MethodPatch, fmt.Sprintf("%s/%s", base, col.ID), `{"name":"Sci-Fi Picks"}`); rec.Code != http.StatusOK {
		t.Fatalf("PATCH collection = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := doReq(editor, http.MethodDelete, fmt.Sprintf("%s/%s/books/%s", base, col.ID, bookID), ""); rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE book from collection = %d", rec.Code)
	}
	if rec := doReq(editor, http.MethodDelete, fmt.Sprintf("%s/%s", base, col.ID), ""); rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE collection = %d", rec.Code)
	}
}
