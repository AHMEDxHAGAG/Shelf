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
		downCommunity, err := migrations.Migrations.ReadFile("migrations/0035_community.down.sql")
		if err != nil {
			t.Error(err)
		} else if _, err = database.Exec(context.Background(), string(downCommunity)); err != nil {
			t.Error(err)
		}
		if downPres, err := migrations.Migrations.ReadFile("migrations/0018_live_library_presence.down.sql"); err == nil {
			_, _ = database.Exec(context.Background(), string(downPres))
		}
		if downPage, err := migrations.Migrations.ReadFile("migrations/0004_reading_page.down.sql"); err != nil {
			t.Error(err)
		} else if _, err = database.Exec(context.Background(), string(downPage)); err != nil {
			t.Error(err)
		}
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
	up, err = migrations.Migrations.ReadFile("migrations/0004_reading_page.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0018_live_library_presence.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0035_community.up.sql")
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
		if r.URL.String() != "https://covers.openlibrary.org/b/id/42-L.jpg?default=false" ||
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
		{"upload", "image/png", pngData},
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
	if lost.Code != 403 || puts.Load() != 3 {
		t.Fatalf("copy after revocation returned %d, blob PUTs=%d", lost.Code, puts.Load())
	}
	if err := setEditor(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	revokeAtPut.Store(true)
	failed := request("upload", "image/jpeg", jpegData)
	if failed.Code != 403 || deletes.Load() != 1 || puts.Load() != 4 {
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
		!strings.Contains(limited.Body.String(), `"code":"rate_limited"`) || puts.Load() != 4 {
		t.Fatalf("admission should reject before decoding or uploading: %d %s", limited.Code, limited.Body)
	}
}

func TestOpenLibraryCopyFallsBackFromLargeToMedium(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		size   int64
		want   int
	}{
		{"missing", 404, 0, 201},
		{"too large", 200, maxDownloadBytes + 1, 201},
		{"corrupt", 200, 0, 201},
		{"throttled", 429, 0, 429},
		{"unavailable", 503, 0, 503},
	} {
		t.Run(tc.name, func(t *testing.T) {
			database := coverDatabase(t)
			space := coverSpaces(t, database)[0]
			var requested []string
			mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				pathname := r.URL.Query().Get("pathname")
				_, _ = io.Copy(io.Discard, r.Body)
				fmt.Fprintf(w, `{"url":%q,"pathname":%q}`, "https://shelf-test.public.blob.vercel-storage.com/"+pathname, pathname)
			}))
			defer mock.Close()
			blob := NewBlobClient("test-token", "shelf-test.public.blob.vercel-storage.com")
			blob.endpoint = mock.URL
			pngData := pngBytes(t, image.NewNRGBA(image.Rect(0, 0, 4, 4)))
			handler := New(database, blob, nil, "covers@example.test")
			handler.download.Transport = coverTransport(func(r *http.Request) (*http.Response, error) {
				requested = append(requested, r.URL.String())
				if strings.Contains(r.URL.Path, "-L.jpg") {
					return &http.Response{StatusCode: tc.status, ContentLength: tc.size, Body: io.NopCloser(strings.NewReader("missing"))}, nil
				}
				return &http.Response{
					StatusCode: http.StatusOK,
					Body:       io.NopCloser(bytes.NewReader(pngData)),
					Header:     http.Header{"Content-Type": {"image/png"}},
				}, nil
			})
			mux := http.NewServeMux()
			Register(mux, handler)
			api := auth.Authenticate(coverVerifier{}, mux)
			req := httptest.NewRequest(http.MethodPost, "/api/v1/spaces/"+space.String()+"/covers/copy",
				strings.NewReader(`{"provider":"ol","cover_ref":"99"}`))
			req.Header.Set("Authorization", "Bearer owner")
			req.Header.Set("Content-Type", "application/json")
			res := httptest.NewRecorder()
			api.ServeHTTP(res, req)
			if res.Code != tc.want {
				t.Fatalf("fallback copy = %d %s", res.Code, res.Body)
			}
			if tc.want != http.StatusCreated {
				if len(requested) != 1 {
					t.Fatalf("unexpected retry: %v", requested)
				}
				return
			}
			if len(requested) != 2 ||
				requested[0] != "https://covers.openlibrary.org/b/id/99-L.jpg?default=false" ||
				requested[1] != "https://covers.openlibrary.org/b/id/99-M.jpg?default=false" {
				t.Fatalf("unexpected OL cover sequence: %v", requested)
			}
		})
	}
}

func TestDiscardStagedCover(t *testing.T) {
	database := coverDatabase(t)
	space := coverSpaces(t, database)[0]
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.profiles(id,display_name) VALUES ('reader','Reader'),('outsider','Outsider')`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.members(space_id,user_id,is_owner,can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress)
		VALUES ($1,'reader',false,false,false,false,false,true)`, space); err != nil {
		t.Fatal(err)
	}

	var blobDeletes atomic.Int32
	var failBlob atomic.Bool
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/delete" {
			blobDeletes.Add(1)
			if failBlob.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer mock.Close()
	blob := NewBlobClient("test-token", "shelf-test.public.blob.vercel-storage.com")
	blob.endpoint = mock.URL
	handler := New(database, blob, nil, "")
	mux := http.NewServeMux()
	Register(mux, handler)
	api := auth.Authenticate(coverVerifier{}, mux)

	insertCover := func() uuid.UUID {
		t.Helper()
		id := uuid.New()
		path := "covers/" + space.String() + "/" + id.String() + ".jpg"
		url := "https://shelf-test.public.blob.vercel-storage.com/" + path
		if _, err := database.Exec(t.Context(), `INSERT INTO shelf.covers(id,space_id,uploader,blob_path,public_url,mime,bytes)
			VALUES ($1,$2,'owner',$3,$4,'image/jpeg',128)`, id, space, path, url); err != nil {
			t.Fatal(err)
		}
		return id
	}
	attachBook := func(coverID uuid.UUID, deleted bool) {
		t.Helper()
		title := coverID.String()
		if _, err := database.Exec(t.Context(), `INSERT INTO shelf.books
			(space_id,title,author,norm_title,norm_author,cover_id,created_by,deleted_at,deleted_by)
			VALUES ($1,$2,'Author',$2,'author',$3,'owner',
			CASE WHEN $4::bool THEN now() END, CASE WHEN $4::bool THEN 'owner' END)`, space, title, coverID, deleted); err != nil {
			t.Fatal(err)
		}
	}
	del := func(user string, coverID uuid.UUID) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodDelete, "/api/v1/spaces/"+space.String()+"/covers/"+coverID.String(), nil)
		req.Header.Set("Authorization", "Bearer "+user)
		rec := httptest.NewRecorder()
		api.ServeHTTP(rec, req)
		return rec
	}

	staged := insertCover()
	active := insertCover()
	trashed := insertCover()
	deferred := insertCover()
	attachBook(active, false)
	attachBook(trashed, true)

	// Authorization checks.
	if rec := del("reader", staged); rec.Code != http.StatusForbidden {
		t.Fatalf("reader discard = %d %s, want 403", rec.Code, rec.Body)
	}
	if rec := del("outsider", staged); rec.Code != http.StatusNotFound {
		t.Fatalf("outsider discard = %d %s, want 404", rec.Code, rec.Body)
	}
	// Missing cover.
	if rec := del("owner", uuid.New()); rec.Code != http.StatusNotFound {
		t.Fatalf("missing discard = %d %s, want 404", rec.Code, rec.Body)
	}
	// Refuse active and trashed book covers.
	for _, tc := range []struct {
		name string
		id   uuid.UUID
	}{
		{"active", active},
		{"trashed", trashed},
	} {
		rec := del("owner", tc.id)
		if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"cover_in_use"`) {
			t.Fatalf("%s cover discard = %d %s, want 409 cover_in_use", tc.name, rec.Code, rec.Body)
		}
	}
	if blobDeletes.Load() != 0 {
		t.Fatalf("blob DELETE called %d times for refused covers", blobDeletes.Load())
	}

	// Cleanly discards unattached staged cover.
	if rec := del("owner", staged); rec.Code != http.StatusNoContent {
		t.Fatalf("staged discard = %d %s, want 204", rec.Code, rec.Body)
	}
	if blobDeletes.Load() != 1 {
		t.Fatalf("blobDeletes = %d, want 1", blobDeletes.Load())
	}
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT EXISTS (SELECT 1 FROM shelf.covers WHERE id=$1)", staged).Scan(&exists); err != nil || exists {
		t.Fatalf("discarded cover still exists: exists=%v err=%v", exists, err)
	}

	// Blob failure still marks retiring_at so maintenance retries and returns 204.
	failBlob.Store(true)
	if rec := del("owner", deferred); rec.Code != http.StatusNoContent {
		t.Fatalf("deferred discard = %d %s, want 204", rec.Code, rec.Body)
	}
	var retiring bool
	if err := database.QueryRow(t.Context(), "SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1", deferred).Scan(&retiring); err != nil || !retiring {
		t.Fatalf("deferred cover not marked retiring_at: retiring=%v err=%v", retiring, err)
	}
}
