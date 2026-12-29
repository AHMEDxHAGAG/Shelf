package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func integrationDB(t *testing.T) *db.DB {
	t.Helper()
	return integrationDBThrough(t, "")
}

func integrationDBThrough(t *testing.T, lastVersion string) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_DATABASE_URL to an empty local PostgreSQL database")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	if !strings.HasPrefix(cfg.Host, "/") && cfg.Host != "127.0.0.1" && cfg.Host != "::1" && cfg.Host != "localhost" {
		t.Fatal("integration tests require a local PostgreSQL database")
	}
	for _, fallback := range cfg.Fallbacks {
		if fallback.Host != cfg.Host {
			t.Fatal("integration database fallback must use the same local host")
		}
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil {
		t.Fatal(err)
	}
	if exists {
		t.Fatal("the integration database must start without a shelf schema")
	}
	up, err := migrations.Migrations.ReadFile("migrations/0001_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := database.Exec(ctx, string(down)); err != nil {
			t.Error(err)
		}
	})
	files, err := fs.Glob(migrations.Migrations, "migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		version := strings.TrimSuffix(strings.TrimPrefix(file, "migrations/"), ".up.sql")
		if version == "0001_shelf" {
			continue
		}
		if lastVersion != "" && version > lastVersion {
			break
		}
		script, err := migrations.Migrations.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(t.Context(), string(script)); err != nil {
			t.Fatal(err)
		}
		rollback, err := migrations.Migrations.ReadFile("migrations/" + version + ".down.sql")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, err := database.Exec(ctx, string(rollback)); err != nil {
				t.Error(err)
			}
		})
	}
	return database
}

// @tier durable — Google sign-in must work after upgrading an existing database,
// remain idempotent, and preserve identity customized in Shelf.
func TestGoogleProfileSyncAfterIdentityMigration(t *testing.T) {
	database := integrationDBThrough(t, "0004_reading_page")
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/neondb/auth/get-session" {
			t.Errorf("unexpected auth upstream path %q", r.URL.Path)
		}
		fmt.Fprint(w, `{"session":{"userId":"google-reader"},"user":{"id":"google-reader","name":"Google Reader","image":"https://lh3.googleusercontent.com/google-avatar"}}`)
	}))
	defer upstream.Close()
	base, err := auth.BaseURL(upstream.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(database, proxy, verifyFunc(func(_ context.Context, token string) (string, error) {
		return token, nil
	}))
	request := func(method, path, body string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Host = "shelf.example"
		r.Header.Set("Origin", "https://shelf.example")
		r.Header.Set("Authorization", "Bearer google-reader")
		r.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != wantStatus {
			t.Fatalf("%s %s = %d, want %d: %s", method, path, w.Code, wantStatus, w.Body)
		}
		return w
	}

	// Reproduce a deployed database missing the profile-identity migration.
	failed := request("POST", "/api/v1/me/sync", "", http.StatusInternalServerError)
	if !strings.Contains(failed.Body.String(), `"code":"internal_error"`) {
		t.Fatalf("unexpected error response: %s", failed.Body)
	}
	script, err := migrations.Migrations.ReadFile("migrations/0005_profile_identity.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(script)); err != nil {
		t.Fatal(err)
	}
	adminScript, err := migrations.Migrations.ReadFile("migrations/0038_platform_admin_panel.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(adminScript)); err != nil {
		t.Fatal(err)
	}
	adminDown, err := migrations.Migrations.ReadFile("migrations/0038_platform_admin_panel.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := database.Exec(ctx, string(adminDown)); err != nil {
			t.Error(err)
		}
	})
	for range 2 {
		profile := readJSON[policy.Profile](t, request("POST", "/api/v1/me/sync", "", http.StatusOK))
		if profile.ID != "google-reader" || profile.DisplayName != "Google Reader" ||
			profile.AvatarURL == nil || *profile.AvatarURL != "https://lh3.googleusercontent.com/google-avatar" {
			t.Fatalf("unexpected synchronized profile: %+v", profile)
		}
	}
	var count int
	if err := database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.profiles WHERE id = 'google-reader'").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("repeated sign-in created %d profiles, want 1", count)
	}
	statusScript, err := migrations.Migrations.ReadFile("migrations/0008_reading_status.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(statusScript)); err != nil {
		t.Fatal(err)
	}
	controlsScript, err := migrations.Migrations.ReadFile("migrations/0011_portfolio_controls.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(controlsScript)); err != nil {
		t.Fatal(err)
	}
	collectionsScript, err := migrations.Migrations.ReadFile("migrations/0012_collections.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(collectionsScript)); err != nil {
		t.Fatal(err)
	}
	collectionsDown, err := migrations.Migrations.ReadFile("migrations/0012_collections.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	reviewsScript, err := migrations.Migrations.ReadFile("migrations/0013_reviews.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(reviewsScript)); err != nil {
		t.Fatal(err)
	}
	activityScript, err := migrations.Migrations.ReadFile("migrations/0014_activity.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(activityScript)); err != nil {
		t.Fatal(err)
	}
	activityDown, err := migrations.Migrations.ReadFile("migrations/0014_activity.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	reviewsDown, err := migrations.Migrations.ReadFile("migrations/0013_reviews.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	controlsDown, err := migrations.Migrations.ReadFile("migrations/0011_portfolio_controls.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := database.Exec(ctx, string(activityDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(reviewsDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(collectionsDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(controlsDown)); err != nil {
			t.Error(err)
		}
	})
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	custom := readJSON[policy.Profile](t, request("PATCH", "/api/v1/me/portfolio",
		fmt.Sprintf(`{"display_name":"My Shelf Name","avatar_jpeg":%q}`, base64.StdEncoding.EncodeToString(photo.Bytes())), http.StatusOK))
	if custom.DisplayName != "My Shelf Name" || custom.AvatarURL == nil || !strings.HasPrefix(*custom.AvatarURL, "/api/v1/avatars/") {
		t.Fatalf("custom identity was not saved: %+v", custom)
	}
	synced := readJSON[policy.Profile](t, request("POST", "/api/v1/me/sync", "", http.StatusOK))
	if synced.DisplayName != custom.DisplayName || synced.AvatarURL == nil || *synced.AvatarURL != *custom.AvatarURL {
		t.Fatalf("Google sign-in overwrote custom identity: %+v", synced)
	}
	persisted := readJSON[policy.Profile](t, request("GET", "/api/v1/me", "", http.StatusOK))
	if persisted.DisplayName != custom.DisplayName || persisted.AvatarURL == nil || *persisted.AvatarURL != *custom.AvatarURL {
		t.Fatalf("custom identity was not persisted after sign-in: %+v", persisted)
	}
}

func TestWalkingSkeleton(t *testing.T) {
	database := integrationDB(t)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/neondb/auth/get-session" || r.Header.Get("Authorization") != "" ||
			r.URL.Query().Get("disableCookieCache") != "true" {
			t.Error("profile sync did not call the trusted session endpoint")
		}
		cookie, err := r.Cookie("__Secure-neon-auth.session_token")
		if err != nil {
			t.Error("profile sync did not forward its first-party cookie")
			return
		}
		fmt.Fprintf(w, `{"session":{"userId":%q},"user":{"id":%q,"name":"Shelf Owner","image":"https://lh3.googleusercontent.com/avatar"}}`,
			cookie.Value, cookie.Value)
	}))
	defer upstream.Close()
	base, err := auth.BaseURL(upstream.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(database, proxy, verifyFunc(func(_ context.Context, token string) (string, error) {
		return token, nil
	}))
	const root = "/api/v1/spaces"
	request := func(method, path, sub, body string, status int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Host = "shelf.example"
		if sub != "" {
			r.Header.Set("Authorization", "Bearer "+sub)
		}
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		for i := 0; i < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s got %d, want %d: %s", method, path, w.Code, status, w.Body)
		}
		return w
	}
	checkError := func(w *httptest.ResponseRecorder, code string) {
		t.Helper()
		response := readJSON[struct {
			Error struct {
				Code string `json:"code"`
				ID   string `json:"request_id"`
			} `json:"error"`
		}](t, w)
		if response.Error.Code != code || response.Error.ID == "" || response.Error.ID != w.Header().Get("X-Request-ID") {
			t.Fatalf("expected %q and request ID, got %s", code, w.Body)
		}
	}

	checkError(request("GET", root, "", "", 401), "unauthenticated")
	checkError(request("GET", "/api/v1/me", "owner", "", 404), "unavailable")
	checkError(request("POST", "/api/v1/me/sync", "owner", "", 403,
		"Cookie", "__Secure-neon-auth.session_token=viewer"), "forbidden")
	profile := readJSON[policy.Profile](t, request("POST", "/api/v1/me/sync", "owner", "", 200,
		"Cookie", "__Secure-neon-auth.session_token=owner"))
	if profile.ID != "owner" || profile.AvatarURL == nil || profile.DisplayName != "Shelf Owner" {
		t.Fatalf("unexpected profile %+v", profile)
	}
	persisted := readJSON[policy.Profile](t, request("GET", "/api/v1/me", "owner", "", 200))
	if persisted.AvatarURL == nil || *persisted.AvatarURL != *profile.AvatarURL || persisted.ID != profile.ID {
		t.Fatalf("profile wasn't persisted: %+v", persisted)
	}
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	request("PATCH", "/api/v1/me/portfolio", "owner", `{"avatar_jpeg":"invalid"}`, 422)
	updated := readJSON[policy.Profile](t, request("PATCH", "/api/v1/me/portfolio", "owner",
		fmt.Sprintf(`{"display_name":"  Shelf Reader  ","avatar_jpeg":%q}`, base64.StdEncoding.EncodeToString(photo.Bytes())), 200))
	if updated.DisplayName != "Shelf Reader" || updated.AvatarURL == nil || !strings.HasPrefix(*updated.AvatarURL, "/api/v1/avatars/") {
		t.Fatalf("unexpected updated profile: %+v", updated)
	}
	wPhoto := request("GET", *updated.AvatarURL, "", "", 200)
	if gotCC := wPhoto.Header().Get("Cache-Control"); gotCC != "public, max-age=31536000, immutable" {
		t.Fatalf("avatar Cache-Control = %q, want immutable 1y", gotCC)
	}
	if _, err := jpeg.Decode(wPhoto.Body); err != nil {
		t.Fatal(err)
	}
	synchronized := readJSON[policy.Profile](t, request("POST", "/api/v1/me/sync", "owner", "", 200,
		"Cookie", "__Secure-neon-auth.session_token=owner"))
	if synchronized.DisplayName != updated.DisplayName || synchronized.AvatarURL == nil || *synchronized.AvatarURL != *updated.AvatarURL {
		t.Fatalf("sign-in sync replaced saved identity: %+v", synchronized)
	}

	checkError(request("POST", root, "owner", `{"name":"x","is_owner":true}`, 400), "malformed")
	checkError(request("POST", root, "owner", `{"name":"`+strings.Repeat("x", 3<<20)+`"}`, 413), "too_large")
	space := readJSON[spaces.Space](t, request("POST", root, "owner", `{"name":"Reading Group"}`, 201))
	if !space.Membership.Owner || !space.Membership.Flags.Track || space.Revision != "1" {
		t.Fatalf("unexpected initial space %+v", space)
	}
	list := readJSON[[]spaces.Space](t, request("GET", root, "owner", "", 200))
	if len(list) != 1 || list[0].ID != space.ID {
		t.Fatalf("unexpected space list %+v", list)
	}
	spacePath := root + "/" + space.ID.String()
	bookRoot, shelfPath := spacePath+"/books", spacePath+"/shelf"
	checkError(request("GET", spacePath, "outsider", "", 404), "unavailable")
	if readJSON[spaces.Space](t, request("GET", spacePath, "owner", "", 200)).ID != space.ID {
		t.Fatal("space detail did not match created space")
	}
	if _, err := database.Exec(t.Context(),
		"INSERT INTO shelf.profiles (id, display_name) VALUES ('viewer', 'Viewer'), ('friend', 'Friend')"); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.members (space_id, user_id, can_track_progress)
		VALUES ($1, 'viewer', false), ($1, 'friend', true)`, space.ID); err != nil {
		t.Fatal(err)
	}
	members := readJSON[[]policy.Member](t, request("GET", spacePath+"/members", "viewer", "", 200))
	if len(members) != 3 {
		t.Fatalf("expected all active members, got %+v", members)
	}

	empty := readJSON[books.Snapshot](t, request("GET", shelfPath, "owner", "", 200))
	if empty.Revision != "1" || empty.Books == nil || len(empty.Books) != 0 {
		t.Fatalf("expected an empty snapshot array, got %+v", empty)
	}
	const draft = `{"title":"Ｓtraße—Guide","author":"É. Reader","description":null,"ol_work_id":null,"cover_id":null,
		"edition":{"label":"Paperback","isbn13":null,"ol_edition_id":null,"pages":240,"toc_source":"manual",
		"chapters":[{"title":"Opening"},{"title":"Closing"}]}}`
	checkError(request("POST", bookRoot, "viewer", draft, 403), "forbidden")
	book := readJSON[books.Book](t, request("POST", bookRoot, "owner", draft, 201))
	if len(book.Editions) != 1 || book.Editions[0].Total != 2 || book.Cover != nil || book.Readers == nil {
		t.Fatalf("unexpected book %+v", book)
	}
	normalized := strings.Replace(draft, "Ｓtraße—Guide", "STRASSE guide", 1)
	checkError(request("POST", bookRoot, "owner", normalized, 409), "possible_duplicate")
	bookPath := bookRoot + "/" + book.ID.String()
	editionPath := bookPath + "/editions/" + book.Editions[0].ID.String()
	if readJSON[books.Book](t, request("GET", bookPath, "viewer", "", 200)).ID != book.ID {
		t.Fatal("book detail did not match created book")
	}
	edition := readJSON[books.Edition](t, request("GET", editionPath, "owner", "", 200))
	if len(edition.Chapters) != 2 || edition.Chapters[1].Position != 1 {
		t.Fatalf("unexpected edition %+v", edition)
	}
	trackingBody := fmt.Sprintf(`{"edition_id":%q,"version":"0"}`, edition.ID)
	mine := readJSON[progress.Mine](t, request("PUT", bookPath+"/progress/me", "owner", trackingBody, 200))
	if mine.Version != "1" || mine.Total != 2 || mine.Checked == nil || mine.UserID != "owner" {
		t.Fatalf("unexpected initial tracking %+v", mine)
	}
	before := request("GET", shelfPath, "owner", "", 200)
	tag := before.Header().Get("ETag")
	if expected := fmt.Sprintf(`W/"v1:%s:owner:3"`, space.ID); tag != expected {
		t.Fatalf("ETag = %q, want %q", tag, expected)
	}
	const ifNoneMatch = "If-None-Match"
	checkError(request("GET", shelfPath, "outsider", "", 404, ifNoneMatch, tag), "unavailable")
	request("GET", shelfPath, "viewer", "", 200, ifNoneMatch, tag)
	cached := request("GET", shelfPath, "owner", "", 304, ifNoneMatch, `"other,tag", `+strings.TrimPrefix(tag, "W/"))
	if cached.Body.Len() != 0 || cached.Header().Get("Vary") != "Authorization" ||
		cached.Header().Get("Cache-Control") != "private, no-cache" || cached.Header().Get("ETag") != tag {
		t.Fatalf("unexpected 304 headers/body: %v %s", cached.Header(), cached.Body)
	}
	firstChapter := edition.Chapters[0].ID
	checkPath := editionPath + "/chapters/" + firstChapter.String() + "/check"
	const checked = `{"checked":true,"version":"1","edition_version":"1"}`
	checkError(request("PUT", checkPath, "owner", `{"checked":true,"version":"1","edition_version":"1","user_id":"friend"}`, 400), "malformed")
	checkError(request("PUT", checkPath, "viewer", checked, 403), "forbidden")
	checkError(request("PUT", checkPath, "friend", checked, 404), "unavailable")
	mine = readJSON[progress.Mine](t, request("PUT", checkPath, "owner", checked, 200))
	if mine.Version != "2" || mine.Percent == nil || *mine.Percent != 50 ||
		len(mine.Checked) != 1 || mine.Checked[0] != firstChapter {
		t.Fatalf("unexpected checked progress %+v", mine)
	}
	checkError(request("PUT", checkPath, "owner", checked, 409), "stale_version")
	unchanged := readJSON[progress.Mine](t, request("PUT", checkPath, "owner",
		`{"checked":true,"version":"2","edition_version":"1"}`, 200))
	if unchanged.Version != "2" {
		t.Fatalf("a no-op chapter check changed the tracking version: %+v", unchanged)
	}
	current := request("GET", shelfPath, "owner", "", 200, ifNoneMatch, tag)
	snapshot := readJSON[books.Snapshot](t, current)
	if snapshot.Revision != "4" || current.Header().Get("ETag") == tag || len(snapshot.Books) != 1 ||
		len(snapshot.Books[0].Readers) != 1 || snapshot.Books[0].Readers[0].Done != 1 {
		t.Fatalf("chapter check missing from revised shelf: %+v", snapshot)
	}
	friend := readJSON[progress.Progress](t, request("GET", bookPath+"/progress", "friend", "", 200))
	if friend.Mine != nil || len(friend.Readers) != 1 || friend.Readers[0].UserID != "owner" {
		t.Fatalf("friend saw incorrect personal progress %+v", friend)
	}

	// Exercise edition switching with a second edition already on the shelf.
	alternate := uuid.New()
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.editions (id, space_id, book_id, label, toc_source)
		VALUES ($1, $2, $3, 'Hardcover', 'manual')`, alternate, space.ID, book.ID); err != nil {
		t.Fatal(err)
	}
	switched := readJSON[progress.Mine](t, request("PUT", bookPath+"/progress/me", "owner",
		fmt.Sprintf(`{"edition_id":%q,"version":"2"}`, alternate), 200))
	if switched.Version != "3" || switched.EditionID != alternate || switched.Percent != nil || len(switched.Checked) != 0 {
		t.Fatalf("unexpected switch result %+v", switched)
	}
	reverted := readJSON[progress.Mine](t, request("PUT", bookPath+"/progress/me", "owner",
		fmt.Sprintf(`{"edition_id":%q,"version":"3"}`, edition.ID), 200))
	if reverted.Version != "4" || len(reverted.Checked) != 1 || reverted.Checked[0] != firstChapter {
		t.Fatalf("switching back did not restore chapter checks %+v", reverted)
	}
	if _, err := database.Exec(t.Context(), "UPDATE shelf.chapters SET retired_at = now() WHERE id = $1", firstChapter); err != nil {
		t.Fatal(err)
	}
	checkError(request("PUT", checkPath, "owner", `{"checked":false,"version":"4","edition_version":"1"}`, 404), "unavailable")
}

func readJSON[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(w.Body.Bytes(), &value); err != nil {
		t.Fatalf("invalid response JSON: %s (%v)", w.Body, err)
	}
	return value
}
