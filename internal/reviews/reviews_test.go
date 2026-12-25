package reviews

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/portfolio"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestValidRating(t *testing.T) {
	for _, r := range []float64{0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5} {
		if !ValidRating(r) {
			t.Fatalf("ValidRating(%v) = false, want true", r)
		}
	}
	for _, r := range []float64{0, -0.5, -1, 0.25, 4.75, 5.5, math.NaN(), math.Inf(1), math.Inf(-1)} {
		if ValidRating(r) {
			t.Fatalf("ValidRating(%v) = true, want false", r)
		}
	}
}

func TestValidBody(t *testing.T) {
	if !ValidBody("") || !ValidBody("Loved the ending.") {
		t.Fatal("expected valid bodies to pass")
	}
	if !ValidBody(strings.Repeat("a", MaxBodyRunes)) {
		t.Fatal("expected max rune body to pass")
	}
	if ValidBody(strings.Repeat("a", MaxBodyRunes+1)) {
		t.Fatal("expected body over max runes to fail")
	}
	if ValidBody("bad\x00body") {
		t.Fatal("expected NUL byte body to fail")
	}
}

func TestAverageFromHalfStars(t *testing.T) {
	if got := AverageFromHalfStars(0, 0); got != nil {
		t.Fatalf("AverageFromHalfStars(0,0) = %v, want nil", *got)
	}
	if got := AverageFromHalfStars(16, 2); got == nil || *got != 4.0 {
		t.Fatalf("AverageFromHalfStars(16,2) = %v, want 4.0", got)
	}
	if got := AverageFromHalfStars(21, 3); got == nil || *got != 3.5 {
		t.Fatalf("AverageFromHalfStars(21,3) = %v, want 3.5", got)
	}
	if got := AverageFromHalfStars(17, 3); got == nil || *got != 2.83 {
		t.Fatalf("AverageFromHalfStars(17,3) = %v, want 2.83", got)
	}
}

func TestParseUpsertInput(t *testing.T) {
	var in upsertInput
	if err := json.Unmarshal([]byte(`{"rating":4.5,"body":"  great book  ","has_spoilers":true,"version":"0"}`), &in); err != nil {
		t.Fatal(err)
	}
	parsed, invalid := parseUpsertInput(in)
	if len(invalid) != 0 {
		t.Fatalf("unexpected invalid fields: %v", invalid)
	}
	if parsed.rating != 4.5 || !parsed.bodyPresent || parsed.body != "great book" || !parsed.hasSpoilersPresent || !parsed.hasSpoilers || !parsed.versionPresent || parsed.version != 0 {
		t.Fatalf("unexpected parsed result: %+v", parsed)
	}

	var bad upsertInput
	if err := json.Unmarshal([]byte(`{"rating":3.2,"body":null,"has_spoilers":null,"version":"abc"}`), &bad); err != nil {
		t.Fatal(err)
	}
	_, invalid = parseUpsertInput(bad)
	if len(invalid) != 4 {
		t.Fatalf("expected 4 invalid fields, got %v", invalid)
	}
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
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() {
		_, _ = database.Exec(context.Background(), `DROP SCHEMA IF EXISTS shelf CASCADE`)
		_, _ = database.Exec(context.Background(), `DROP TABLE IF EXISTS public.shelf_schema_migrations`)
		database.Close()
	})

	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatalf("connect test db: %v", err)
	}
	defer conn.Close(ctx)

	if _, err := conn.Exec(ctx, `DROP SCHEMA IF EXISTS shelf CASCADE`); err != nil {
		t.Fatalf("reset shelf schema: %v", err)
	}
	if _, err := conn.Exec(ctx, `DROP TABLE IF EXISTS public.shelf_schema_migrations`); err != nil {
		t.Fatalf("reset migrations table: %v", err)
	}

	files, err := migrations.Migrations.ReadDir("migrations")
	if err != nil {
		t.Fatalf("read migrations dir: %v", err)
	}
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".up.sql") {
			continue
		}
		sqlBytes, err := migrations.Migrations.ReadFile("migrations/" + f.Name())
		if err != nil {
			t.Fatalf("read %s: %v", f.Name(), err)
		}
		if _, err := conn.Exec(ctx, string(sqlBytes)); err != nil {
			t.Fatalf("apply %s: %v", f.Name(), err)
		}
	}
	return database
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func testMux(database *db.DB, userID string) http.Handler {
	mux := http.NewServeMux()
	router := &policy.Router{
		Mux:     mux,
		DB:      database,
		Subject: auth.Subject,
	}
	Register(router, database)
	portfolio.Register(router, database)
	authed := auth.Authenticate(staticVerifier{}, mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Authorization", "Bearer "+userID)
		authed.ServeHTTP(w, r)
	})
}

func doJSON(t *testing.T, handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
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

func TestReviewsIntegration(t *testing.T) {
	database := openTestDB(t)
	ctx := context.Background()

	ownerID := "user-owner"
	aliceID := "user-alice"
	formerID := "user-former"
	outsiderID := "user-outsider"

	spaceID := uuid.New()
	bookID := uuid.New()
	editionID := uuid.New()
	trashedBookID := uuid.New()

	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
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
		INSERT INTO shelf.profiles (id, display_name, handle, portfolio_public) VALUES
			($1, 'Owner', 'owner-handle', true),
			($2, 'Alice', 'alice-private', false),
			($3, 'Former', 'former-handle', true),
			($4, 'Outsider', 'outsider-handle', true)`, ownerID, aliceID, formerID, outsiderID); err != nil {
		t.Fatalf("seed profiles: %v", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Reading Circle', $2)`, spaceID, ownerID); err != nil {
		t.Fatalf("seed space: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress, left_at) VALUES
			($1, $2, true, true, true, true, true, true, NULL),
			($1, $3, false, false, false, false, false, true, NULL),
			($1, $4, false, false, false, false, false, true, now())`, spaceID, ownerID, aliceID, formerID); err != nil {
		t.Fatalf("seed members: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.books (space_id, id, title, author, norm_title, norm_author, created_by, deleted_at, deleted_by) VALUES
			($1, $2, 'Dune', 'Frank Herbert', 'dune', 'frank herbert', $4, NULL, NULL),
			($1, $3, 'Trashed Book', 'Nobody', 'trashed book', 'nobody', $4, now(), $4)`, spaceID, bookID, trashedBookID, ownerID); err != nil {
		t.Fatalf("seed books: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.editions (space_id, book_id, id, label, pages, toc_source) VALUES
			($1, $2, $3, 'Hardcover', 500, 'manual')`, spaceID, bookID, editionID); err != nil {
		t.Fatalf("seed edition: %v", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO shelf.tracking (space_id, book_id, user_id, edition_id, status) VALUES
			($1, $2, $3, $4, 'finished')`, spaceID, bookID, ownerID, editionID); err != nil {
		t.Fatalf("seed tracking: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("commit seed: %v", err)
	}

	base := fmt.Sprintf("/api/v1/spaces/%s/books/%s/reviews", spaceID, bookID)
	trashedBase := fmt.Sprintf("/api/v1/spaces/%s/books/%s/reviews", spaceID, trashedBookID)

	// Outsider cannot read or write.
	outsiderHandler := testMux(database, outsiderID)
	if rec := doJSON(t, outsiderHandler, http.MethodGet, base, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider GET = %d, want 404 (%s)", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, outsiderHandler, http.MethodPut, base+"/me", `{"rating":5}`); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider PUT = %d, want 404", rec.Code)
	}

	// Trashed book returns 404.
	ownerHandler := testMux(database, ownerID)
	if rec := doJSON(t, ownerHandler, http.MethodGet, trashedBase, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("trashed book GET = %d, want 404", rec.Code)
	}

	// Owner creates a review with spoiler flag.
	rec := doJSON(t, ownerHandler, http.MethodPut, base+"/me", `{"rating":4.5,"body":"  Spice must flow  ","has_spoilers":true,"version":"0"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner PUT = %d: %s", rec.Code, rec.Body.String())
	}
	var created Review
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Rating != 4.5 || created.Body != "Spice must flow" || !created.HasSpoilers || created.Version != "1" {
		t.Fatalf("unexpected created review: %+v", created)
	}
	if created.Handle == nil || *created.Handle != "owner-handle" {
		t.Fatalf("expected public handle, got %v", created.Handle)
	}

	// No-op PUT does not bump version.
	rec = doJSON(t, ownerHandler, http.MethodPut, base+"/me", `{"rating":4.5,"body":"Spice must flow","has_spoilers":true,"version":"1"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("noop PUT = %d: %s", rec.Code, rec.Body.String())
	}
	var same Review
	if err := json.Unmarshal(rec.Body.Bytes(), &same); err != nil {
		t.Fatal(err)
	}
	if same.Version != "1" {
		t.Fatalf("noop PUT bumped version to %s, want 1", same.Version)
	}

	// Stale version returns 409.
	rec = doJSON(t, ownerHandler, http.MethodPut, base+"/me", `{"rating":5,"version":"99"}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale PUT = %d, want 409", rec.Code)
	}

	// Alice (private portfolio) creates rating-only review.
	aliceHandler := testMux(database, aliceID)
	rec = doJSON(t, aliceHandler, http.MethodPut, base+"/me", `{"rating":3.5,"version":"0"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("alice PUT = %d: %s", rec.Code, rec.Body.String())
	}

	// Former member row directly in DB must be excluded from list and average.
	if _, err := conn.Exec(ctx, `INSERT INTO shelf.book_reviews (space_id, book_id, user_id, rating, body) VALUES ($1, $2, $3, 1.0, 'Ignored')`, spaceID, bookID, formerID); err != nil {
		t.Fatal(err)
	}

	// List reviews verifies average (4.5 + 3.5)/2 = 4.0, count = 2, and handle privacy.
	rec = doJSON(t, aliceHandler, http.MethodGet, base, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("alice GET = %d: %s", rec.Code, rec.Body.String())
	}
	var list BookReviews
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.RatingCount != 2 || list.AverageRating == nil || *list.AverageRating != 4.0 {
		t.Fatalf("unexpected aggregate: count=%d avg=%v", list.RatingCount, list.AverageRating)
	}
	if list.Mine == nil || list.Mine.UserID != aliceID {
		t.Fatalf("expected alice mine review, got %+v", list.Mine)
	}
	for _, rev := range list.Reviews {
		if rev.UserID == aliceID && rev.Handle != nil {
			t.Fatalf("expected private user handle to be nil, got %q", *rev.Handle)
		}
		if rev.UserID == formerID {
			t.Fatal("former member review should not appear")
		}
	}

	// Portfolio surfaces owner's rating and review on public portfolio when book is visible.
	rec = doJSON(t, outsiderHandler, http.MethodGet, "/api/v1/portfolios/owner-handle", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("public portfolio GET = %d: %s", rec.Code, rec.Body.String())
	}
	var pub portfolio.Portfolio
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil {
		t.Fatal(err)
	}
	if len(pub.FinishedBooks) != 1 || pub.FinishedBooks[0].MyRating == nil || *pub.FinishedBooks[0].MyRating != 4.5 {
		t.Fatalf("expected rating 4.5 on public portfolio: %+v", pub.FinishedBooks)
	}
	if pub.FinishedBooks[0].MyReview == nil || *pub.FinishedBooks[0].MyReview != "Spice must flow" || !pub.FinishedBooks[0].MyReviewSpoilers {
		t.Fatalf("expected review + spoilers on public portfolio: %+v", pub.FinishedBooks)
	}

	// Hiding the book suppresses it (and its review) from the public portfolio.
	if _, err := conn.Exec(ctx, `INSERT INTO shelf.portfolio_book_prefs (user_id, book_id, hidden) VALUES ($1, $2, true)`, ownerID, bookID); err != nil {
		t.Fatal(err)
	}
	rec = doJSON(t, outsiderHandler, http.MethodGet, "/api/v1/portfolios/owner-handle", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("public portfolio after hide = %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "Spice must flow") {
		t.Fatalf("hidden book review leaked to public portfolio: %s", rec.Body.String())
	}

	// Delete own review is idempotent.
	if rec := doJSON(t, aliceHandler, http.MethodDelete, base+"/me", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("alice DELETE = %d, want 204", rec.Code)
	}
	if rec := doJSON(t, aliceHandler, http.MethodDelete, base+"/me", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("alice second DELETE = %d, want 204", rec.Code)
	}
}
