package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
)

type fakeAuthServer struct {
	mu              sync.Mutex
	server          *httptest.Server
	proxy           *auth.Proxy
	sessions        map[string]string // cookie value -> user ID
	revokeCalls     int
	signOutCalls    int
	rejectRevoke404 bool
}

func newFakeAuthServer(t *testing.T, rejectRevoke404 bool) *fakeAuthServer {
	t.Helper()
	f := &fakeAuthServer{
		sessions:        make(map[string]string),
		rejectRevoke404: rejectRevoke404,
	}
	f.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie("__Secure-neon-auth.session_token")
		token := ""
		if err == nil {
			token = c.Value
		}
		f.mu.Lock()
		userID, ok := f.sessions[token]
		f.mu.Unlock()

		switch r.URL.Path {
		case "/neondb/auth/get-session":
			if !ok {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"session": map[string]any{"userId": userID},
				"user":    map[string]any{"id": userID, "name": userID, "email": userID + "@example.com"},
			})
		case "/neondb/auth/revoke-sessions":
			if f.rejectRevoke404 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if !ok {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			f.mu.Lock()
			f.revokeCalls++
			for tok, uid := range f.sessions {
				if uid == userID {
					delete(f.sessions, tok)
				}
			}
			f.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":true}`))
		case "/neondb/auth/sign-out":
			if !ok {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			f.mu.Lock()
			f.signOutCalls++
			delete(f.sessions, token)
			f.mu.Unlock()
			http.SetCookie(w, &http.Cookie{
				Name:     "__Secure-neon-auth.session_token",
				Value:    "",
				Path:     "/",
				MaxAge:   -1,
				HttpOnly: true,
				Secure:   true,
			})
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"success":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(f.server.Close)

	base, err := auth.BaseURL(f.server.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", f.server.Client())
	if err != nil {
		t.Fatal(err)
	}
	f.proxy = proxy
	return f
}

func (f *fakeAuthServer) addSession(token, userID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessions[token] = userID
}

func (f *fakeAuthServer) hasSession(token string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.sessions[token]
	return ok
}

func testAvatarJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func newTestAccountHandler(t *testing.T, authSrv *fakeAuthServer) (http.Handler, *phase4) {
	t.Helper()
	database := integrationDB(t)
	verifier := verifyFunc(func(_ context.Context, raw string) (string, error) {
		if raw == "" || raw == "invalid" {
			return "", httpx.Unauthenticated
		}
		return raw, nil
	})
	var proxy *auth.Proxy
	if authSrv != nil {
		proxy = authSrv.proxy
	}
	handler := newHandler(database, proxy, verifier)
	return handler, &phase4{t: t, database: database, handler: handler}
}

func callAccountEndpoint(handler http.Handler, method, path, bearer, cookie, origin string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	req.Host = "shelf.example"
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if cookie != "" {
		req.Header.Set("Cookie", "__Secure-neon-auth.session_token="+cookie)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestDeleteAccountUnauthenticatedAndOriginChecks(t *testing.T) {
	authSrv := newFakeAuthServer(t, false)
	handler, p := newTestAccountHandler(t, authSrv)
	p.profiles("alice", "bob")
	authSrv.addSession("tok-alice", "alice")
	authSrv.addSession("tok-bob", "bob")

	// Unauthenticated request returns 401 with WWW-Authenticate: Bearer.
	rec := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "", "", "")
	if rec.Code != http.StatusUnauthorized || rec.Header().Get("WWW-Authenticate") != "Bearer" {
		t.Fatalf("unauthenticated DELETE /api/v1/me = %d WWW-Auth=%q body=%s",
			rec.Code, rec.Header().Get("WWW-Authenticate"), rec.Body.String())
	}

	// Cross-origin request is rejected with 403 and leaves profile/session intact.
	rec = callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "alice", "tok-alice", "https://evil.example")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin DELETE /api/v1/me = %d body=%s", rec.Code, rec.Body.String())
	}
	if !authSrv.hasSession("tok-alice") {
		t.Fatal("cross-origin rejection must not revoke session")
	}

	// Mismatched cookie subject is rejected with 403 and leaves both accounts intact.
	rec = callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "alice", "tok-bob", "https://shelf.example")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("mismatched cookie DELETE /api/v1/me = %d body=%s", rec.Code, rec.Body.String())
	}
	if !authSrv.hasSession("tok-bob") || !authSrv.hasSession("tok-alice") {
		t.Fatal("mismatched cookie rejection must not revoke sessions")
	}
	var count int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.profiles WHERE id IN ('alice','bob')").Scan(&count); err != nil || count != 2 {
		t.Fatalf("profiles count = %d err=%v, want 2", count, err)
	}
}

func TestDeleteAccountBlockedBySoleOwnerSpaces(t *testing.T) {
	authSrv := newFakeAuthServer(t, false)
	handler, p := newTestAccountHandler(t, authSrv)
	p.profiles("owner", "coowner")
	authSrv.addSession("tok-owner", "owner")

	solo1, _ := p.createSpace("owner")
	solo2, _ := p.createSpace("owner")
	shared, sharedPath := p.createSpace("owner")
	p.joinReader(sharedPath, "owner", "coowner")
	current := readJSON[spaces.Space](t, p.expect("GET", sharedPath, "owner", 200, ""))
	p.expect("POST", sharedPath+"/transfer-ownership", "owner", 200, transferBody(current.Revision, "coowner", "1", "reader"))

	rec := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "owner", "tok-owner", "https://shelf.example")
	if rec.Code != http.StatusConflict {
		t.Fatalf("sole-owner DELETE /api/v1/me = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Details struct {
				Spaces []struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"spaces"`
			} `json:"details"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error payload: %v", err)
	}
	if payload.Error.Code != "last_owner" {
		t.Fatalf("error code = %q, want last_owner", payload.Error.Code)
	}
	gotIDs := make(map[string]bool)
	for _, s := range payload.Error.Details.Spaces {
		gotIDs[s.ID] = true
		if s.Name == "" {
			t.Fatalf("blocking space %s missing name", s.ID)
		}
	}
	if len(gotIDs) != 2 || !gotIDs[solo1.ID.String()] || !gotIDs[solo2.ID.String()] || gotIDs[shared.ID.String()] {
		t.Fatalf("blocking spaces = %+v, want [%s, %s] (not %s)", payload.Error.Details.Spaces, solo1.ID, solo2.ID, shared.ID)
	}
	if !authSrv.hasSession("tok-owner") {
		t.Fatal("409 last_owner must not revoke session")
	}
	if got := callAccountEndpoint(handler, http.MethodGet, "/api/v1/me", "owner", "", ""); got.Code != http.StatusOK {
		t.Fatalf("profile must remain after 409 last_owner, got %d", got.Code)
	}
}

func TestDeleteAccountMultiMemberSurvivalPurgeAndSessionRevocation(t *testing.T) {
	authSrv := newFakeAuthServer(t, false)
	handler, p := newTestAccountHandler(t, authSrv)
	p.profiles("departing", "coowner", "reader")
	authSrv.addSession("tok-departing-1", "departing")
	authSrv.addSession("tok-departing-2", "departing")
	authSrv.addSession("tok-coowner", "coowner")

	avatarID := uuid.New()
	avatarBytes := testAvatarJPEG(t)
	avatarURL := "/api/v1/avatars/" + avatarID.String()
	handle := "departing-reader"
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.profiles
		SET handle = $2, bio = 'My reading bio', portfolio_public = true,
		    custom_display_name = true, avatar_id = $3, avatar_image = $4, avatar_url = $5
		WHERE id = $1`, "departing", handle, avatarID, avatarBytes, avatarURL); err != nil {
		t.Fatal(err)
	}

	// Departing user creates a space (so they are owner_witness), transfers ownership before leaving.
	createdSpace, spacePath := p.createSpace("departing")
	spaceID := createdSpace.ID
	p.joinReader(spacePath, "departing", "coowner")
	p.joinReader(spacePath, "departing", "reader")
	current := readJSON[spaces.Space](t, p.expect("GET", spacePath, "departing", 200, ""))
	p.expect("POST", spacePath+"/transfer-ownership", "departing", 200, transferBody(current.Revision, "coowner", "1", "reader"))

	// Departing user creates an outstanding invite.
	var inviteID uuid.UUID
	tokenHash := sha256.Sum256([]byte("outstanding-invite-token"))
	if err := p.database.QueryRow(t.Context(), `INSERT INTO shelf.invites
		(space_id, creator, token_hash, expires_at, max_uses)
		VALUES ($1, 'departing', $2, now() + interval '48 hours', 5)
		RETURNING id`, spaceID, tokenHash[:]).Scan(&inviteID); err != nil {
		t.Fatal(err)
	}

	// Departing user uploads a cover and a cover_attempt.
	coverID := uuid.New()
	blobPath := fmt.Sprintf("covers/%s/%s.jpg", spaceID, coverID)
	publicURL := "https://blob.example/" + blobPath
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.covers
		(id, space_id, uploader, blob_path, public_url, mime, bytes)
		VALUES ($1, $2, 'departing', $3, $4, 'image/jpeg', 1234)`,
		coverID, spaceID, blobPath, publicURL); err != nil {
		t.Fatal(err)
	}
	attemptCoverID := uuid.New()
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.cover_attempts
		(id, subject, space_id, lease_expires_at, blob_path, public_url, reserved_bytes, state, cover_id, finished_at)
		VALUES ($1, 'departing', $2, now() + interval '1 hour', $3, $4, 1234, 'committed', $5, now())`,
		attemptCoverID, spaceID, blobPath, publicURL, coverID); err != nil {
		t.Fatal(err)
	}

	// Departing user creates an active book and a trashed book (deleted_by = departing).
	activeBookID := uuid.New()
	trashedBookID := uuid.New()
	editionID := uuid.New()
	chapterID := uuid.New()
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.books
		(id, space_id, title, author, norm_title, norm_author, cover_id, created_by)
		VALUES ($1, $2, 'Dune', 'Frank Herbert', 'dune', 'frank herbert', $3, 'departing')`,
		activeBookID, spaceID, coverID); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.books
		(id, space_id, title, author, norm_title, norm_author, created_by, deleted_at, deleted_by)
		VALUES ($1, $2, 'Trashed Book', 'Anon Author', 'trashed book', 'anon author', 'departing', now(), 'departing')`,
		trashedBookID, spaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.editions
		(id, space_id, book_id, label, toc_source)
		VALUES ($1, $2, $3, 'Hardcover', 'manual')`,
		editionID, spaceID, activeBookID); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.chapters
		(id, edition_id, title, position)
		VALUES ($1, $2, 'Chapter 1', 0)`,
		chapterID, editionID); err != nil {
		t.Fatal(err)
	}

	// Departing user has tracking + chapter_checks.
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.tracking
		(space_id, user_id, book_id, edition_id, status)
		VALUES ($1, 'departing', $2, $3, 'reading')`,
		spaceID, activeBookID, editionID); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.chapter_checks
		(space_id, user_id, book_id, edition_id, chapter_id)
		VALUES ($1, 'departing', $2, $3, $4)`,
		spaceID, activeBookID, editionID, chapterID); err != nil {
		t.Fatal(err)
	}

	// Departing user uploaded a committed private PDF + pdf_upload_attempt.
	pdfAttemptID := uuid.New()
	pdfID := uuid.New()
	pdfHash := hex.EncodeToString(sha256.New().Sum(nil))
	storageKey := fmt.Sprintf("pdfs/%s/%s.pdf", spaceID, pdfID)
	legalAt := time.Now().UTC().Truncate(time.Microsecond)
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.pdf_upload_attempts
		(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
		 original_filename, legal_attested_at, expires_at, state, finished_at)
		VALUES ($1, $2, $3, $4, 'departing', $5, $6, 1024, 'dune.pdf', $7, now() + interval '1 hour', 'committed', now())`,
		pdfAttemptID, spaceID, activeBookID, editionID, storageKey, pdfHash, legalAt); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.edition_pdfs
		(id, space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
		 byte_size, page_count, original_filename, printed_page_offset, uploaded_by, legal_attested_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'etag-1', $7, 1024, 100, 'dune.pdf', 0, 'departing', $8)`,
		pdfID, spaceID, activeBookID, editionID, pdfAttemptID, storageKey, pdfHash, legalAt); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.pdf_annotations
		(pdf_id, space_id, user_id, version, bookmarks, pages)
		VALUES
		  ($1, $2, 'departing', 1, '[{"page":3,"label":"mine"}]'::jsonb, '{}'::jsonb),
		  ($1, $2, 'coowner', 2, '[{"page":7,"label":"keep"}]'::jsonb, '{}'::jsonb)`,
		pdfID, spaceID); err != nil {
		t.Fatal(err)
	}

	var revBefore int64
	if err := p.database.QueryRow(t.Context(), "SELECT revision FROM shelf.spaces WHERE id = $1", spaceID).Scan(&revBefore); err != nil {
		t.Fatal(err)
	}

	// Execute account deletion.
	rec := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "departing", "tok-departing-1", "https://shelf.example")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE /api/v1/me = %d body=%s, want 204", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("unexpected security headers: Cache-Control=%q Referrer-Policy=%q",
			rec.Header().Get("Cache-Control"), rec.Header().Get("Referrer-Policy"))
	}

	// Auth cookie cleared on 204.
	var clearedTokenCookie bool
	for _, c := range rec.Result().Cookies() {
		if c.Name == "__Secure-neon-auth.session_token" && c.MaxAge <= 0 && c.Value == "" && c.Path == "/" && c.Secure && c.HttpOnly {
			clearedTokenCookie = true
		}
	}
	if !clearedTokenCookie {
		t.Fatalf("expected cleared __Secure-neon-auth.session_token cookie, got %v", rec.Header().Values("Set-Cookie"))
	}

	// All sessions for departing user were revoked; coowner session unaffected.
	if authSrv.hasSession("tok-departing-1") || authSrv.hasSession("tok-departing-2") {
		t.Fatal("expected all active sessions for deleted user to be revoked")
	}
	if !authSrv.hasSession("tok-coowner") {
		t.Fatal("must not revoke other users' sessions")
	}

	// Public profile, avatar, and GET /api/v1/me are all gone.
	if got := callAccountEndpoint(handler, http.MethodGet, "/api/v1/me", "departing", "", ""); got.Code != http.StatusNotFound {
		t.Fatalf("GET /api/v1/me after delete = %d, want 404", got.Code)
	}
	if got := callAccountEndpoint(handler, http.MethodGet, "/api/v1/portfolios/"+handle, "", "", ""); got.Code != http.StatusNotFound {
		t.Fatalf("GET /api/v1/portfolios/%s after delete = %d, want 404", handle, got.Code)
	}
	if got := callAccountEndpoint(handler, http.MethodGet, avatarURL, "", "", ""); got.Code != http.StatusNotFound {
		t.Fatalf("GET %s after delete = %d, want 404", avatarURL, got.Code)
	}

	// Zero rows referencing old subject ID anywhere.
	for _, query := range []struct {
		name, sql string
	}{
		{"profiles", "SELECT count(*) FROM shelf.profiles WHERE id = $1"},
		{"members", "SELECT count(*) FROM shelf.members WHERE user_id = $1"},
		{"tracking", "SELECT count(*) FROM shelf.tracking WHERE user_id = $1"},
		{"chapter_checks", "SELECT count(*) FROM shelf.chapter_checks WHERE user_id = $1"},
		{"invites", "SELECT count(*) FROM shelf.invites WHERE creator = $1"},
		{"covers", "SELECT count(*) FROM shelf.covers WHERE uploader = $1"},
		{"books.created_by", "SELECT count(*) FROM shelf.books WHERE created_by = $1"},
		{"books.deleted_by", "SELECT count(*) FROM shelf.books WHERE deleted_by = $1"},
		{"pdf_annotations", "SELECT count(*) FROM shelf.pdf_annotations WHERE user_id = $1"},
		{"edition_pdfs", "SELECT count(*) FROM shelf.edition_pdfs WHERE uploaded_by = $1"},
		{"cover_attempts", "SELECT count(*) FROM shelf.cover_attempts WHERE subject = $1"},
		{"pdf_upload_attempts", "SELECT count(*) FROM shelf.pdf_upload_attempts WHERE uploaded_by = $1"},
		{"spaces.owner_witness", "SELECT count(*) FROM shelf.spaces WHERE owner_witness = $1"},
	} {
		var count int
		if err := p.database.QueryRow(t.Context(), query.sql, "departing").Scan(&count); err != nil {
			t.Fatalf("%s check failed: %v", query.name, err)
		}
		if count != 0 {
			t.Fatalf("%s still has %d rows referencing deleted user", query.name, count)
		}
	}

	// Space revision bumped and owner_witness repointed to surviving co-owner.
	var revAfter int64
	var witness string
	if err := p.database.QueryRow(t.Context(), "SELECT revision, owner_witness FROM shelf.spaces WHERE id = $1", spaceID).Scan(&revAfter, &witness); err != nil {
		t.Fatal(err)
	}
	if revAfter <= revBefore {
		t.Fatalf("space revision = %d, want > %d", revAfter, revBefore)
	}
	if witness != "coowner" {
		t.Fatalf("owner_witness = %q, want coowner", witness)
	}

	// Surviving records stay intact with anonymized tombstone attribution.
	var bookCreator, trashedCreator, trashedDeleter, coverUploader, inviteCreator, pdfUploader, pdfState string
	var inviteRevoked bool
	if err := p.database.QueryRow(t.Context(), "SELECT created_by FROM shelf.books WHERE id = $1", activeBookID).Scan(&bookCreator); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), "SELECT created_by, deleted_by FROM shelf.books WHERE id = $1", trashedBookID).Scan(&trashedCreator, &trashedDeleter); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), "SELECT uploader FROM shelf.covers WHERE id = $1", coverID).Scan(&coverUploader); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), "SELECT creator, (revoked_at IS NOT NULL) FROM shelf.invites WHERE id = $1", inviteID).Scan(&inviteCreator, &inviteRevoked); err != nil {
		t.Fatal(err)
	}
	if err := p.database.QueryRow(t.Context(), `SELECT ep.uploaded_by, a.state
		FROM shelf.edition_pdfs ep JOIN shelf.pdf_upload_attempts a ON a.id = ep.attempt_id
		WHERE ep.id = $1`, pdfID).Scan(&pdfUploader, &pdfState); err != nil {
		t.Fatal(err)
	}
	for label, id := range map[string]string{
		"bookCreator":    bookCreator,
		"trashedCreator": trashedCreator,
		"trashedDeleter": trashedDeleter,
		"coverUploader":  coverUploader,
		"inviteCreator":  inviteCreator,
		"pdfUploader":    pdfUploader,
	} {
		if !strings.HasPrefix(id, "deleted:") {
			t.Fatalf("%s = %q, want deleted:<uuid>", label, id)
		}
	}
	if !inviteRevoked {
		t.Fatal("outstanding invite from deleted user must be revoked")
	}
	if pdfState != "committed" {
		t.Fatalf("pdf_upload_attempts state = %q, want committed", pdfState)
	}
	var coownerAnnVersion int64
	if err := p.database.QueryRow(t.Context(), `SELECT version FROM shelf.pdf_annotations WHERE pdf_id = $1 AND user_id = 'coowner'`, pdfID).Scan(&coownerAnnVersion); err != nil {
		t.Fatalf("co-owner pdf_annotations lost during uploader deletion: %v", err)
	}
	if coownerAnnVersion != 2 {
		t.Fatalf("co-owner pdf_annotations version = %d, want 2", coownerAnnVersion)
	}

	// Surviving co-owner still sees the book and only active members (coowner + reader).
	booksRec := p.expect("GET", spacePath+"/books", "coowner", 200, "")
	if !strings.Contains(booksRec.Body.String(), "Dune") {
		t.Fatalf("surviving space lost active book: %s", booksRec.Body.String())
	}
	membersRec := p.expect("GET", spacePath+"/members", "coowner", 200, "")
	if strings.Contains(membersRec.Body.String(), "departing") || strings.Contains(membersRec.Body.String(), "Deleted account") {
		t.Fatalf("active members list leaked departed/tombstone user: %s", membersRec.Body.String())
	}

	// Re-calling DELETE /api/v1/me with revoked cookie returns 401.
	if got := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "departing", "tok-departing-1", "https://shelf.example"); got.Code != http.StatusUnauthorized {
		t.Fatalf("repeat DELETE with revoked cookie = %d, want 401", got.Code)
	}
	// Re-calling DELETE /api/v1/me without cookie returns 404 unavailable.
	if got := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "departing", "", ""); got.Code != http.StatusNotFound {
		t.Fatalf("repeat DELETE without cookie = %d, want 404", got.Code)
	}
}

func TestDeleteAccountFallbackSignOutAndNoTombstoneWhenUnreferenced(t *testing.T) {
	authSrv := newFakeAuthServer(t, true)
	handler, p := newTestAccountHandler(t, authSrv)
	p.profiles("solo", "other")
	authSrv.addSession("tok-solo", "solo")

	// Join and leave a space without creating any books/covers/invites/PDFs.
	_, spacePath := p.createSpace("other")
	p.joinReader(spacePath, "other", "solo")
	p.expect("POST", spacePath+"/leave", "solo", 204, "")

	rec := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "solo", "tok-solo", "https://shelf.example")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE /api/v1/me = %d body=%s, want 204", rec.Code, rec.Body.String())
	}
	authSrv.mu.Lock()
	signOutCalls := authSrv.signOutCalls
	authSrv.mu.Unlock()
	if signOutCalls != 1 {
		t.Fatalf("signOutCalls = %d, want 1 fallback call", signOutCalls)
	}
	if authSrv.hasSession("tok-solo") {
		t.Fatal("expected session revoked via sign-out fallback")
	}

	var tombstones int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.profiles WHERE id LIKE 'deleted:%'").Scan(&tombstones); err != nil {
		t.Fatal(err)
	}
	if tombstones != 0 {
		t.Fatalf("expected 0 tombstone profiles for unreferenced account, got %d", tombstones)
	}
}

func TestDeleteAccountSucceedsAfterResyncingFreshProfile(t *testing.T) {
	authSrv := newFakeAuthServer(t, false)
	handler, p := newTestAccountHandler(t, authSrv)
	p.profiles("user-rejoin")
	authSrv.addSession("tok-rejoin-1", "user-rejoin")

	rec := callAccountEndpoint(handler, http.MethodDelete, "/api/v1/me", "user-rejoin", "tok-rejoin-1", "https://shelf.example")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("first DELETE /api/v1/me = %d body=%s", rec.Code, rec.Body.String())
	}

	// Simulate user signing back in later with Google and syncing a fresh profile.
	authSrv.addSession("tok-rejoin-2", "user-rejoin")
	syncRec := callAccountEndpoint(handler, http.MethodPost, "/api/v1/me/sync", "user-rejoin", "tok-rejoin-2", "https://shelf.example")
	if syncRec.Code != http.StatusOK {
		t.Fatalf("POST /api/v1/me/sync after deletion = %d body=%s", syncRec.Code, syncRec.Body.String())
	}
	if strings.Contains(syncRec.Body.String(), "Deleted account") {
		t.Fatalf("fresh profile inherited tombstone name: %s", syncRec.Body.String())
	}
}
