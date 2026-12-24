package covers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func coverDatabase(t *testing.T) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_COVERS_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_COVERS_DATABASE_URL to an empty local database")
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil || (!strings.HasPrefix(config.Host, "/") && config.Host != "localhost" &&
		config.Host != "127.0.0.1" && config.Host != "::1") {
		t.Fatal("cover tests require a local PostgreSQL database")
	}
	for _, fallback := range config.Fallbacks {
		if fallback.Host != config.Host {
			t.Fatal("cover test database fallbacks must use the same local host")
		}
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("cover test database needs an empty schema: exists=%v, err=%v", exists, err)
	}
	up, err := migrations.Migrations.ReadFile("migrations/0001_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if downPort, err := migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.down.sql"); err == nil {
			_, _ = database.Exec(context.Background(), string(downPort))
		}
		if _, err := database.Exec(context.Background(), "DROP TABLE IF EXISTS shelf.cover_attempts"); err != nil {
			t.Error(err)
		}
		down, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
		if err != nil {
			t.Error(err)
			return
		}
		if _, err := database.Exec(context.Background(), string(down)); err != nil {
			t.Error(err)
		}
	})
	up, err = migrations.Migrations.ReadFile("migrations/0002_cover_attempts.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	return database
}

type coverVerifier struct{}

func (coverVerifier) Verify(_ context.Context, token string) (string, error) { return token, nil }

type thumbnailLookupFunc func(context.Context, string) (string, error)

func (lookup thumbnailLookupFunc) CachedGoogleThumbnail(ctx context.Context, id string) (string, error) {
	return lookup(ctx, id)
}

type coverCopyBody struct {
	io.Reader
	reads int
}

func (body *coverCopyBody) Read(p []byte) (int, error) {
	body.reads++
	return body.Reader.Read(p)
}

func TestCopyAdmissionPrecedesBodyAndProvider(t *testing.T) {
	database := coverDatabase(t)
	space := coverSpaces(t, database)[0]
	lookups := 0
	handler := New(database, NewBlobClient("test-token", ""), thumbnailLookupFunc(func(ctx context.Context, id string) (string, error) {
		lookups++
		if _, bounded := ctx.Deadline(); !bounded || id != "google-id" {
			t.Errorf("unexpected thumbnail lookup: id=%q, deadline set=%v", id, bounded)
		}
		return "", httpx.Unavailable
	}), "")
	handler.download.Transport = coverTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected cover download")
		return nil, nil
	})
	mux := http.NewServeMux()
	Register(mux, handler)
	api := auth.Authenticate(coverVerifier{}, mux)
	request := func(body io.Reader) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/spaces/"+space.String()+"/covers/copy", body)
		req.Header.Set("Authorization", "Bearer owner")
		req.Header.Set("Content-Type", "application/json")
		result := httptest.NewRecorder()
		api.ServeHTTP(result, req)
		return result
	}
	const googleCopy = `{"provider":"google","cover_ref":"google-id"}`
	oversized := &coverCopyBody{Reader: strings.NewReader(googleCopy + strings.Repeat(" ", maxCopyBodyBytes))}
	if res := request(oversized); res.Code != http.StatusRequestEntityTooLarge || oversized.reads == 0 {
		t.Fatalf("oversized streaming body: status=%d, reads=%d", res.Code, oversized.reads)
	}
	if res := request(strings.NewReader("{")); res.Code != http.StatusBadRequest {
		t.Fatalf("malformed body: status=%d", res.Code)
	}
	for range 8 {
		if res := request(strings.NewReader(googleCopy)); res.Code != httpx.Unavailable.Status {
			t.Fatalf("provider failure: status=%d, body=%s", res.Code, res.Body)
		}
	}
	var failed, total int
	if err := database.QueryRow(t.Context(), `SELECT count(*) FILTER (WHERE state='failed' AND billed_ops=0),count(*)
		FROM shelf.cover_attempts WHERE subject='owner'`).Scan(&failed, &total); err != nil || failed != 10 || total != 10 {
		t.Fatalf("pre-PUT failures: failed=%d, total=%d, err=%v", failed, total, err)
	}
	blocked := &coverCopyBody{Reader: strings.NewReader(googleCopy)}
	res := request(blocked)
	if res.Code != http.StatusTooManyRequests || res.Header().Get("Retry-After") == "" || blocked.reads != 0 || lookups != 8 {
		t.Fatalf("denied copy: status=%d, body reads=%d, thumbnail lookups=%d", res.Code, blocked.reads, lookups)
	}
}

func TestCoverHandlersCheckPermissionAndStageOrCleanUp(t *testing.T) {
	database := coverDatabase(t)
	space := uuid.New()
	err := database.Transaction(t.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.profiles(id,display_name) VALUES ('owner','Owner'),('editor','Editor')"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "INSERT INTO shelf.spaces(id,name,owner_witness) VALUES ($1,'Space','owner')", space); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.members(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
			VALUES ($1,'owner',true,true,true,true,true,true), ($1,'editor',false,false,true,false,false,false)`, space)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	setEditor := func(ctx context.Context, value bool) error {
		_, err := database.Exec(ctx, "UPDATE shelf.members SET can_edit_books=$1 WHERE space_id=$2 AND user_id='editor'", value, space)
		return err
	}
	var puts, deletes, downloads atomic.Int32
	var revokeAtPut, revokeAtDownload atomic.Bool
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/delete" {
			deletes.Add(1)
			w.WriteHeader(http.StatusOK)
			return
		}
		puts.Add(1)
		pathname := r.URL.Query().Get("pathname")
		pathID := strings.TrimSuffix(strings.TrimPrefix(pathname, "covers/"+space.String()+"/"), ".jpg")
		if _, err := uuid.Parse(pathID); err != nil || r.Method != http.MethodPut {
			t.Errorf("unexpected Blob upload: %s %s", r.Method, pathname)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || len(body) == 0 || http.DetectContentType(body) != "image/jpeg" {
			t.Errorf("Blob upload body: size=%d, err=%v", len(body), err)
		}
		if revokeAtPut.Load() {
			if err := setEditor(r.Context(), false); err != nil {
				t.Error(err)
			}
		}
		fmt.Fprintf(w, `{"url":%q,"pathname":%q}`, "https://shelf-test.public.blob.vercel-storage.com/"+pathname, pathname)
	}))
	defer mock.Close()
	blob := NewBlobClient("test-token", "shelf-test.public.blob.vercel-storage.com")
	blob.endpoint = mock.URL
	source := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	pngData := pngBytes(t, source)
	jpegData, err := encodeJPEG(source)
	if err != nil {
		t.Fatal(err)
	}
	handler := New(database, blob, nil, "covers@example.test")
	handler.download.Transport = coverTransport(func(r *http.Request) (*http.Response, error) {
		downloads.Add(1)
		if r.URL.String() != "https://covers.openlibrary.org/b/id/42-M.jpg?default=false" ||
			r.UserAgent() != "Shelf/1.0 (covers@example.test)" {
			t.Errorf("unexpected provider request: %s, UA %q", r.URL, r.UserAgent())
		}
		if revokeAtDownload.Load() {
			if err := setEditor(r.Context(), false); err != nil {
				t.Error(err)
			}
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(pngData)),
			Header: http.Header{"Content-Type": {"image/png"}}}, nil
	})
	mux := http.NewServeMux()
	Register(mux, handler)
	api := auth.Authenticate(coverVerifier{}, mux)
	request := func(action, mediaType string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/v1/spaces/"+space.String()+"/covers/"+action, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer editor")
		req.Header.Set("Content-Type", mediaType)
		result := httptest.NewRecorder()
		api.ServeHTTP(result, req)
		return result
	}
	for _, test := range []struct {
		action, media string
		body          []byte
	}{
		{"upload", "image/jpeg", jpegData},
		{"copy", "application/json", []byte(`{"provider":"ol","cover_ref":"42"}`)},
	} {
		result := request(test.action, test.media, test.body)
		var cover Cover
		if result.Code != 201 || json.Unmarshal(result.Body.Bytes(), &cover) != nil || cover.ID == uuid.Nil {
			t.Fatalf("%s response = %d %s", test.action, result.Code, result.Body)
		}
		var uploader, mime, url string
		var size int
		if err := database.QueryRow(t.Context(), "SELECT uploader,mime,public_url,bytes FROM shelf.covers WHERE id=$1", cover.ID).
			Scan(&uploader, &mime, &url, &size); err != nil || uploader != "editor" || mime != "image/jpeg" || url != cover.PublicURL || size >= maxJPEGBytes {
			t.Fatalf("staged cover: uploader=%s MIME=%s size=%d URL=%s err=%v", uploader, mime, size, url, err)
		}
	}
	disallowed := request("copy", "application/json", []byte(`{"provider":"ol","cover_ref":"https://untrusted.test/image.jpg"}`))
	if disallowed.Code != 422 || downloads.Load() != 1 {
		t.Fatalf("non-ID copy response=%d, downloads=%d", disallowed.Code, downloads.Load())
	}
	revokeAtDownload.Store(true)
	lost := request("copy", "application/json", []byte(`{"provider":"ol","cover_ref":"42"}`))
	if lost.Code != 403 || puts.Load() != 2 {
		t.Fatalf("copy after revocation returned %d, blob PUTs=%d", lost.Code, puts.Load())
	}
	if err := setEditor(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	revokeAtPut.Store(true)
	failed := request("upload", "image/jpeg", jpegData)
	if failed.Code != 403 || deletes.Load() != 1 || puts.Load() != 3 {
		t.Fatalf("upload after revocation returned %d, blob PUTs=%d, cleanup deletes=%d", failed.Code, puts.Load(), deletes.Load())
	}
	var reserved int
	if err := database.QueryRow(t.Context(), `SELECT coalesce(sum(reserved_bytes),0) FROM shelf.cover_attempts
		WHERE subject='editor' AND state='cleanup_needed'`).Scan(&reserved); err != nil || reserved != maxJPEGBytes {
		t.Fatalf("inline deletion released reserved bytes early: reserved=%d, err=%v", reserved, err)
	}
	if err := setEditor(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := admit(t.Context(), database, space, "editor"); err != nil {
			t.Fatal(err)
		}
	}
	limited := request("upload", "image/jpeg", []byte("not an image"))
	if limited.Code != 429 || limited.Header().Get("Retry-After") == "" ||
		!strings.Contains(limited.Body.String(), `"code":"rate_limited"`) || puts.Load() != 3 {
		t.Fatalf("admission should reject before decoding or uploading: %d %s", limited.Code, limited.Body)
	}

}
