package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/admin"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
)

type claimsVerifyFunc func(context.Context, string) (string, time.Time, error)

func (f claimsVerifyFunc) Verify(ctx context.Context, raw string) (string, error) {
	sub, _, err := f(ctx, raw)
	return sub, err
}

func (f claimsVerifyFunc) VerifyClaims(ctx context.Context, raw string) (string, time.Time, error) {
	return f(ctx, raw)
}

func newAdminTestHarness(t *testing.T, deps ...Handlers) (*db.DB, http.Handler, map[string]time.Time) {
	t.Helper()
	database := integrationDB(t)
	base, err := auth.BaseURL("https://auth.example")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", auth.UpstreamClient())
	if err != nil {
		t.Fatal(err)
	}
	issuedAt := map[string]time.Time{}
	var cfg Handlers
	if len(deps) > 0 {
		cfg = deps[0]
	}
	verifier := claimsVerifyFunc(func(_ context.Context, token string) (string, time.Time, error) {
		if iat, ok := issuedAt[token]; ok {
			return strings.Split(token, "|")[0], iat, nil
		}
		return strings.Split(token, "|")[0], time.Now().UTC(), nil
	})
	handler := newHandlerWith(database, proxy, verifier, cfg)
	return database, handler, issuedAt
}

func adminReq(t *testing.T, handler http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Host = "shelf.example"
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func expectAdmin(t *testing.T, handler http.Handler, method, path, token string, wantStatus int, body string) *httptest.ResponseRecorder {
	t.Helper()
	rec := adminReq(t, handler, method, path, token, body)
	if rec.Code != wantStatus {
		t.Fatalf("%s %s as %q = %d, want %d: %s", method, path, token, rec.Code, wantStatus, rec.Body.String())
	}
	return rec
}

// @tier durable
func TestAdminAuthLastAdminLockAndAuditImmutability(t *testing.T) {
	database, handler, _ := newAdminTestHarness(t)
	ctx := t.Context()

	_, err := database.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name, email) VALUES
		('mostafa', 'Mostafa Mahmoud', 'mostafa@example.com'),
		('ahmed', 'Ahmed Hagag', 'ahmed@example.com'),
		('reader', 'Regular Reader', 'reader@example.com')`)
	if err != nil {
		t.Fatal(err)
	}

	// Bootstrap dry-run must not mutate DB and must report missing profile without creating it.
	dry, err := admin.Bootstrap(ctx, database, []string{"mostafa", "missing-id"}, "Initial bootstrap", true)
	if err != nil {
		t.Fatal(err)
	}
	if len(dry.Granted) != 1 || dry.Granted[0] != "mostafa" || len(dry.Missing) != 1 || dry.Missing[0] != "missing-id" {
		t.Fatalf("unexpected dry-run bootstrap result: %+v", dry)
	}
	var count int
	if err := database.QueryRow(ctx, "SELECT count(*) FROM shelf.platform_admins").Scan(&count); err != nil || count != 0 {
		t.Fatalf("dry-run mutated platform_admins: count=%d err=%v", count, err)
	}

	// Real bootstrap grants mostafa and stays idempotent on repeat.
	applied, err := admin.Bootstrap(ctx, database, []string{"mostafa", "missing-id"}, "Initial bootstrap", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(applied.Granted) != 1 || applied.Granted[0] != "mostafa" || len(applied.Missing) != 1 {
		t.Fatalf("unexpected bootstrap result: %+v", applied)
	}
	repeat, err := admin.Bootstrap(ctx, database, []string{"mostafa"}, "Initial bootstrap", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(repeat.Granted) != 0 || len(repeat.Existing) != 1 || repeat.Existing[0] != "mostafa" {
		t.Fatalf("repeat bootstrap not idempotent: %+v", repeat)
	}

	// Verify GET /api/v1/me exposes server-computed is_platform_admin.
	meAdmin := readJSON[policy.Profile](t, expectAdmin(t, handler, "GET", "/api/v1/me", "mostafa", 200, ""))
	if meAdmin.IsPlatformAdmin == nil || !*meAdmin.IsPlatformAdmin {
		t.Fatalf("expected is_platform_admin=true for mostafa, got %+v", meAdmin)
	}
	meReader := readJSON[policy.Profile](t, expectAdmin(t, handler, "GET", "/api/v1/me", "reader", 200, ""))
	if meReader.IsPlatformAdmin == nil || *meReader.IsPlatformAdmin {
		t.Fatalf("expected is_platform_admin=false for reader, got %+v", meReader)
	}

	// Unauthenticated -> 401; non-admin -> 403 across every admin route.
	adminRoutes := []struct{ method, path, body string }{
		{"GET", "/api/v1/admin/stats", ""},
		{"GET", "/api/v1/admin/users", ""},
		{"GET", "/api/v1/admin/users/reader", ""},
		{"POST", "/api/v1/admin/users/reader/revoke-sessions", `{}`},
		{"POST", "/api/v1/admin/users/reader/suspend", `{"reason":"test"}`},
		{"POST", "/api/v1/admin/users/reader/unsuspend", `{}`},
		{"PUT", "/api/v1/admin/users/reader/platform-admin", `{"enabled":true}`},
		{"GET", "/api/v1/admin/spaces", ""},
		{"GET", "/api/v1/admin/spaces/" + uuid.NewString(), ""},
		{"PATCH", "/api/v1/admin/spaces/" + uuid.NewString(), `{"name":"x"}`},
		{"DELETE", "/api/v1/admin/spaces/" + uuid.NewString(), ""},
		{"GET", "/api/v1/admin/books", ""},
		{"DELETE", "/api/v1/admin/books/" + uuid.NewString(), ""},
		{"GET", "/api/v1/admin/storage/orphans", ""},
		{"POST", "/api/v1/admin/storage/cleanup", `{"scope":"all","dry_run":true}`},
		{"GET", "/api/v1/admin/toc/summary", ""},
		{"GET", "/api/v1/admin/audit-log", ""},
		{"GET", "/api/v1/admin/settings", ""},
		{"PATCH", "/api/v1/admin/settings", `{"signups_enabled":true}`},
	}
	for _, rt := range adminRoutes {
		failure(t, expectAdmin(t, handler, rt.method, rt.path, "", 401, rt.body), "unauthenticated")
		failure(t, expectAdmin(t, handler, rt.method, rt.path, "reader", 403, rt.body), "forbidden")
	}

	// Cannot revoke the last super-admin or suspend self.
	failure(t, expectAdmin(t, handler, "PUT", "/api/v1/admin/users/mostafa/platform-admin", "mostafa", 409, `{"enabled":false}`), "last_admin")
	failure(t, expectAdmin(t, handler, "POST", "/api/v1/admin/users/mostafa/suspend", "mostafa", 409, `{"reason":"self"}`), "last_admin")

	// Grant ahmed super_admin, then revoking mostafa succeeds, and revoking ahmed (now last) fails.
	granted := readJSON[admin.UserSummary](t, expectAdmin(t, handler, "PUT", "/api/v1/admin/users/ahmed/platform-admin", "mostafa", 200, `{"enabled":true,"note":"Co-admin"}`))
	if !granted.IsPlatformAdmin {
		t.Fatalf("expected ahmed to become platform admin")
	}
	revoked := readJSON[admin.UserSummary](t, expectAdmin(t, handler, "PUT", "/api/v1/admin/users/mostafa/platform-admin", "ahmed", 200, `{"enabled":false,"reason":"rotation"}`))
	if revoked.IsPlatformAdmin {
		t.Fatalf("expected mostafa admin flag revoked")
	}
	failure(t, expectAdmin(t, handler, "PUT", "/api/v1/admin/users/ahmed/platform-admin", "ahmed", 409, `{"enabled":false}`), "last_admin")

	// Audit log must reject UPDATE and DELETE at the database trigger layer.
	if _, err := database.Exec(ctx, "UPDATE shelf.admin_audit_log SET reason = 'tampered'"); err == nil {
		t.Fatal("expected UPDATE on shelf.admin_audit_log to fail")
	}
	if _, err := database.Exec(ctx, "DELETE FROM shelf.admin_audit_log"); err == nil {
		t.Fatal("expected DELETE on shelf.admin_audit_log to fail")
	}
}

// @tier durable
func TestAdminSuspensionAndTokenRevocation(t *testing.T) {
	database, handler, issuedAt := newAdminTestHarness(t)
	ctx := t.Context()

	_, err := database.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name, email) VALUES
		('admin1', 'Admin One', 'admin1@example.com'),
		('victim', 'Victim User', 'victim@example.com')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Bootstrap(ctx, database, []string{"admin1"}, "test", false); err != nil {
		t.Fatal(err)
	}

	// Seed a space and active presence lease for victim.
	space := readJSON[struct{ ID uuid.UUID }](t, expectAdmin(t, handler, "POST", "/api/v1/spaces", "victim", 201, `{"name":"Victim Space"}`))
	if _, err := database.Exec(ctx, `INSERT INTO shelf.presence_leases
		(space_id, user_id, session_id, membership_joined_at, state, seq, expires_at)
		SELECT space_id, user_id, 'session_abcdef123456', joined_at, 'browsing', 1, now() + interval '5 minutes'
		FROM shelf.members WHERE space_id = $1 AND user_id = 'victim'`, space.ID); err != nil {
		t.Fatal(err)
	}

	// Inspecting user records an audited sensitive read.
	detail := readJSON[admin.UserDetailResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/users/victim", "admin1", 200, ""))
	if detail.User.Email == nil || *detail.User.Email != "victim@example.com" || len(detail.ActiveSessions) != 1 {
		t.Fatalf("unexpected user detail: %+v", detail)
	}

	// Old token issued before revocation fails with 401; new token issued after succeeds.
	oldTok := "victim|old"
	newTok := "victim|new"
	issuedAt[oldTok] = time.Now().UTC().Add(-10 * time.Second)
	expectAdmin(t, handler, "GET", "/api/v1/me", oldTok, 200, "")

	rev := readJSON[struct {
		LeasesCleared int64 `json:"leases_cleared"`
	}](t, expectAdmin(t, handler, "POST", "/api/v1/admin/users/victim/revoke-sessions", "admin1", 200, `{"reason":"security check"}`))
	if rev.LeasesCleared != 1 {
		t.Fatalf("expected 1 cleared lease, got %d", rev.LeasesCleared)
	}
	issuedAt[newTok] = time.Now().UTC().Add(5 * time.Second)
	failure(t, expectAdmin(t, handler, "GET", "/api/v1/me", oldTok, 401, ""), "unauthenticated")
	expectAdmin(t, handler, "GET", "/api/v1/me", newTok, 200, "")

	// Suspend blocks access immediately with 403 account_suspended; unsuspend restores.
	expectAdmin(t, handler, "POST", "/api/v1/admin/users/victim/suspend", "admin1", 200, `{"reason":"Abuse report"}`)
	failure(t, expectAdmin(t, handler, "GET", "/api/v1/me", newTok, 403, ""), "account_suspended")
	expectAdmin(t, handler, "POST", "/api/v1/admin/users/victim/unsuspend", "admin1", 200, `{"reason":"Resolved"}`)
	issuedAt["victim|after"] = time.Now().UTC().Add(10 * time.Second)
	expectAdmin(t, handler, "GET", "/api/v1/me", "victim|after", 200, "")

	// Check audit log entries exist and filter cleanly.
	auditResp := readJSON[admin.AuditLogResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/audit-log?target_type=user&target_id=victim", "admin1", 200, ""))
	if len(auditResp.Items) < 4 {
		t.Fatalf("expected at least 4 audit events for victim, got %d", len(auditResp.Items))
	}
}

// @tier durable
func TestAdminStatsSpacesBooksStorageAndSettings(t *testing.T) {
	rl := DefaultRateLimitConfig()
	rl.Disabled = true
	database, handler, _ := newAdminTestHarness(t, Handlers{RateLimits: &rl})
	ctx := t.Context()

	_, err := database.Exec(ctx, `INSERT INTO shelf.profiles (id, display_name, email, last_seen_at) VALUES
		('mostafa', 'Mostafa', 'mostafa@example.com', now()),
		('ahmed', 'Ahmed', 'ahmed@example.com', now()),
		('alice', 'Alice', 'alice@example.com', now())`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Bootstrap(ctx, database, []string{"mostafa"}, "init", false); err != nil {
		t.Fatal(err)
	}

	// Create space with two books (one with chapters, one without), plus Drive PDF & S3 PDF.
	space := readJSON[struct{ ID uuid.UUID }](t, expectAdmin(t, handler, "POST", "/api/v1/spaces", "alice", 201, `{"name":"Classics"}`))
	spacePath := "/api/v1/spaces/" + space.ID.String()
	b1 := readJSON[books.Book](t, expectAdmin(t, handler, "POST", spacePath+"/books", "alice", 201,
		`{"title":"Dune","author":"Frank Herbert","description":null,"ol_work_id":null,"cover_id":null,"edition":{"label":"HC","isbn13":"9780441172719","ol_edition_id":null,"pages":600,"toc_source":"manual","chapters":[{"title":"Ch 1"}]}}`))
	b2 := readJSON[books.Book](t, expectAdmin(t, handler, "POST", spacePath+"/books", "alice", 201,
		`{"title":"Untitled Draft","author":"Author B","description":null,"ol_work_id":null,"cover_id":null,"edition":{"label":"PB","isbn13":null,"ol_edition_id":null,"pages":100,"toc_source":"manual","chapters":[]}}`))

	digest := func(s string) string {
		h := sha256.Sum256([]byte(s))
		return hex.EncodeToString(h[:])
	}
	attestedAt := time.Now().UTC().Truncate(time.Microsecond)
	att1, att2, expAtt := uuid.New(), uuid.New(), uuid.New()
	key1, key2, expKey := pdfs.ObjectKey(space.ID, att1), pdfs.ObjectKey(space.ID, att2), pdfs.ObjectKey(space.ID, expAtt)
	for _, row := range []struct {
		id     uuid.UUID
		bookID uuid.UUID
		edID   uuid.UUID
		key    string
		etag   string
		bytes  int64
	}{
		{att1, b1.ID, b1.Editions[0].ID, key1, "drive:file123", 1000},
		{att2, b2.ID, b2.Editions[0].ID, key2, `"s3-etag-1"`, 2500},
	} {
		if _, err := database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
			(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state,finished_at)
			VALUES ($1,$2,$3,$4,'alice',$5,$6,$7,'f.pdf',$8,$8,$9,'committed',$8)`,
			row.id, space.ID, row.bookID, row.edID, row.key, digest(row.key), row.bytes, attestedAt, attestedAt.Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(ctx, `INSERT INTO shelf.edition_pdfs
			(space_id,book_id,edition_id,attempt_id,storage_key,storage_etag,sha256,byte_size,page_count,original_filename,uploaded_by,legal_attested_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,10,'f.pdf','alice',$9)`,
			space.ID, row.bookID, row.edID, row.id, row.key, row.etag, digest(row.key), row.bytes, attestedAt); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state)
		VALUES ($1,$2,$3,$4,'alice',$5,$6,500,'stale.pdf',now()-interval '2 hours',now()-interval '2 hours',now()-interval '1 hour','pending')`,
		expAtt, space.ID, b1.ID, b1.Editions[0].ID, expKey, digest(expKey)); err != nil {
		t.Fatal(err)
	}
	// Completed study session & expired lease
	if _, err := database.Exec(ctx, `INSERT INTO shelf.study_sessions (user_id, space_id, status, accumulated_seconds)
		VALUES ('alice', $1, 'completed', 3600)`, space.ID); err != nil {
		t.Fatal(err)
	}

	// Stats check
	stats := readJSON[admin.StatsResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/stats?range=7d", "mostafa", 200, ""))
	if stats.Users.Total != 3 || stats.Spaces.Total != 1 || stats.Catalog.LiveBooks != 2 ||
		stats.Catalog.Editions != 2 || stats.Catalog.EditionsWithToc != 1 || stats.Catalog.TocCoveragePct != 50.0 ||
		stats.Storage.DrivePDFBytes != 1000 || stats.Storage.S3PDFBytes != 2500 ||
		stats.Storage.ExpiredPendingPDFs != 1 || stats.Study.TotalSeconds != 3600 || len(stats.Series) != 7 {
		t.Fatalf("unexpected stats payload: %+v", stats)
	}
	failure(t, expectAdmin(t, handler, "GET", "/api/v1/admin/stats?range=365d", "mostafa", 422, ""), "invalid_input")

	// ToC summary
	toc := readJSON[admin.TocSummaryResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/toc/summary", "mostafa", 200, ""))
	if toc.TotalEditions != 2 || toc.EditionsMissingToc != 1 || toc.BySource.Manual != 2 || len(toc.Spaces) != 1 {
		t.Fatalf("unexpected toc summary: %+v", toc)
	}

	// Space management: rename, archive, restore, add full collaborator, transfer owner
	updatedSpace := readJSON[admin.SpaceDetailResponse](t, expectAdmin(t, handler, "PATCH", "/api/v1/admin/spaces/"+space.ID.String(), "mostafa", 200,
		`{"name":"Curated Classics","archived":true,"member_updates":[{"user_id":"ahmed","action":"upsert"}],"transfer_owner_to":"mostafa","reason":"co-ownership setup"}`))
	if updatedSpace.Space.Name != "Curated Classics" || updatedSpace.Space.ArchivedAt == nil || updatedSpace.Space.OwnerID != "mostafa" || len(updatedSpace.Members) != 3 {
		t.Fatalf("unexpected updated space: %+v", updatedSpace)
	}
	expectAdmin(t, handler, "GET", spacePath+"/books", "mostafa", 404, "")
	expectAdmin(t, handler, "PATCH", "/api/v1/admin/spaces/"+space.ID.String(), "mostafa", 200, `{"archived":false}`)
	expectAdmin(t, handler, "GET", spacePath+"/books", "mostafa", 200, "")

	// Global book search + force purge with confirmation guard
	bookList := readJSON[admin.BookListResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/books?q=Dune", "mostafa", 200, ""))
	if len(bookList.Items) != 1 || bookList.Items[0].ID != b1.ID {
		t.Fatalf("unexpected global book search: %+v", bookList)
	}
	failure(t, expectAdmin(t, handler, "DELETE", "/api/v1/admin/books/"+b1.ID.String(), "mostafa", 409, ""), "confirmation_required")
	expectAdmin(t, handler, "DELETE", "/api/v1/admin/books/"+b1.ID.String()+"?confirm="+b1.ID.String()+"&reason=copyright", "mostafa", 204, "")
	var att1State string
	if err := database.QueryRow(ctx, "SELECT state FROM shelf.pdf_upload_attempts WHERE id = $1", att1).Scan(&att1State); err != nil || att1State != "cleanup_needed" {
		t.Fatalf("expected att1 cleanup_needed after admin purge, got %q err=%v", att1State, err)
	}

	// Storage orphans + bounded lease cleanup
	if _, err := database.Exec(ctx, `INSERT INTO shelf.presence_leases
		(space_id, user_id, session_id, membership_joined_at, state, seq, expires_at)
		SELECT space_id, user_id, 'expired_session_123456', joined_at, 'browsing', 1, now() - interval '10 minutes'
		FROM shelf.members WHERE space_id = $1 AND user_id = 'alice'`, space.ID); err != nil {
		t.Fatal(err)
	}
	orphans := readJSON[admin.StorageOrphansResponse](t, expectAdmin(t, handler, "GET", "/api/v1/admin/storage/orphans", "mostafa", 200, ""))
	if orphans.PDFAttemptsCount < 2 || orphans.ExpiredLeasesCount != 1 {
		t.Fatalf("unexpected orphans response: %+v", orphans)
	}
	dryClean := readJSON[admin.StorageCleanupResponse](t, expectAdmin(t, handler, "POST", "/api/v1/admin/storage/cleanup", "mostafa", 200, `{"scope":"leases","dry_run":true,"limit":10}`))
	if dryClean.LeasesTargeted != 1 || dryClean.LeasesPruned != 0 {
		t.Fatalf("dry run should not prune leases: %+v", dryClean)
	}
	realClean := readJSON[admin.StorageCleanupResponse](t, expectAdmin(t, handler, "POST", "/api/v1/admin/storage/cleanup", "mostafa", 200, `{"scope":"leases","dry_run":false,"limit":10}`))
	if realClean.LeasesPruned != 1 {
		t.Fatalf("expected 1 lease pruned, got %+v", realClean)
	}

	// Platform settings switches & maintenance banner
	savedSettings := readJSON[admin.PlatformSettings](t, expectAdmin(t, handler, "PATCH", "/api/v1/admin/settings", "mostafa", 200,
		`{"signups_enabled":false,"invites_enabled":false,"public_spaces_enabled":false,"maintenance_banner":"Scheduled maintenance tonight","reason":"ops"}`))
	if savedSettings.SignupsEnabled || savedSettings.InvitesEnabled || savedSettings.PublicSpacesEnabled || savedSettings.MaintenanceBanner != "Scheduled maintenance tonight" {
		t.Fatalf("unexpected settings: %+v", savedSettings)
	}
	meWithBanner := readJSON[policy.Profile](t, expectAdmin(t, handler, "GET", "/api/v1/me", "alice", 200, ""))
	if meWithBanner.MaintenanceBanner == nil || *meWithBanner.MaintenanceBanner != "Scheduled maintenance tonight" {
		t.Fatalf("expected maintenance banner on /me, got %+v", meWithBanner)
	}
	// Non-admin invite creation is blocked when invites_enabled=false.
	failure(t, expectAdmin(t, handler, "POST", spacePath+"/invites", "alice", 403, `{}`), "invites_disabled")

	// Space delete confirmation guard + commit
	failure(t, expectAdmin(t, handler, "DELETE", "/api/v1/admin/spaces/"+space.ID.String(), "mostafa", 409, ""), "confirmation_required")
	expectAdmin(t, handler, "DELETE", "/api/v1/admin/spaces/"+space.ID.String()+"?confirm="+space.ID.String()+"&reason=cleanup", "mostafa", 204, "")
	var remainingSpaces int
	if err := database.QueryRow(ctx, "SELECT count(*) FROM shelf.spaces WHERE id = $1", space.ID).Scan(&remainingSpaces); err != nil || remainingSpaces != 0 {
		t.Fatalf("expected space deleted, count=%d err=%v", remainingSpaces, err)
	}
}

// @tier durable
func TestAdminDedicatedRateLimit(t *testing.T) {
	rl := DefaultRateLimitConfig()
	rl.AdminRead = httpx.RateLimitRule{Name: "admin_read", Limit: 1, Window: time.Minute}
	rl.AdminIP = httpx.RateLimitRule{Name: "admin_ip", Limit: 100, Window: time.Minute}
	database, handler, _ := newAdminTestHarness(t, Handlers{RateLimits: &rl})
	ctx := t.Context()
	if _, err := database.Exec(ctx, "INSERT INTO shelf.profiles (id, display_name) VALUES ('admin_rl', 'Admin RL')"); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Bootstrap(ctx, database, []string{"admin_rl"}, "rl test", false); err != nil {
		t.Fatal(err)
	}
	expectAdmin(t, handler, "GET", "/api/v1/admin/settings", "admin_rl", 200, "")
	res := expectAdmin(t, handler, "GET", "/api/v1/admin/settings", "admin_rl", 429, "")
	failure(t, res, "rate_limited")
}

// @tier durable
func TestAdminSignupsDisabledBlocksNewProfileSync(t *testing.T) {
	database := integrationDB(t)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"session":{"userId":"brand-new-user"},"user":{"id":"brand-new-user","name":"Brand New","email":"NewUser@Example.com"}}`)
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
	ctx := t.Context()
	if _, err := database.Exec(ctx, "UPDATE shelf.platform_settings SET signups_enabled = false WHERE id = true"); err != nil {
		t.Fatal(err)
	}
	syncReq := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/v1/me/sync", nil)
		r.Host = "shelf.example"
		r.Header.Set("Origin", "https://shelf.example")
		r.Header.Set("Authorization", "Bearer brand-new-user")
		r.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	blocked := syncReq()
	if blocked.Code != http.StatusForbidden {
		t.Fatalf("expected 403 signups_disabled, got %d: %s", blocked.Code, blocked.Body.String())
	}
	failure(t, blocked, "signups_disabled")

	// Re-enable sign-ups and verify normalized email & last_seen_at persist.
	if _, err := database.Exec(ctx, "UPDATE shelf.platform_settings SET signups_enabled = true WHERE id = true"); err != nil {
		t.Fatal(err)
	}
	ok := syncReq()
	if ok.Code != http.StatusOK {
		t.Fatalf("expected 200 after enabling signups, got %d: %s", ok.Code, ok.Body.String())
	}
	var email *string
	var lastSeen *time.Time
	if err := database.QueryRow(ctx, "SELECT email, last_seen_at FROM shelf.profiles WHERE id = 'brand-new-user'").Scan(&email, &lastSeen); err != nil {
		t.Fatal(err)
	}
	if email == nil || *email != "newuser@example.com" || lastSeen == nil {
		t.Fatalf("expected persisted lowercase email & last_seen_at, got email=%v lastSeen=%v", email, lastSeen)
	}
}
