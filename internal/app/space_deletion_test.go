package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// lifecycleDB opens an empty local PostgreSQL database and applies all
// migrations through 0035_community, cleaning up on test exit.
func lifecycleDB(t *testing.T) *db.DB {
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
	execSQL := func(name string) {
		t.Helper()
		script, err := migrations.Migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(t.Context(), string(script)); err != nil {
			t.Fatalf("exec %s: %v", name, err)
		}
	}
	for _, version := range []string{
		"0001_shelf",
		"0002_cover_attempts",
		"0003_reader_portfolio",
		"0004_reading_page",
		"0005_profile_identity",
		"0006_indexes_and_handle_fix",
		"0007_edition_pdfs",
		"0008_reading_status",
		"0009_page_tracking",
		"0010_pdf_annotations",
		"0011_portfolio_controls",
		"0012_collections",
		"0014_activity",
		"0018_live_library_presence",
		"0019_room_slot_reassignment",
		"0020_room_interaction",
		"0021_book_placement",
		"0022_gallery_capacity",
		"0023_winter_garden",
		"0024_study_room",
		"0025_radio_xsong",
		"0026_shelf_order",
		"0027_room_stream",
		"0028_whiteboard",
		"0029_pdf_positions",
		"0030_space_drive",
		"0031_presence_typing", "0032_room_emotes", "0033_private_boards", "0034_single_owner", "0035_community", "0036_book_purge_activity", "0038_platform_admin_panel",
	} {
		execSQL(version + ".up.sql")
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		for _, version := range []string{
			"0038_platform_admin_panel", "0036_book_purge_activity", "0035_community", "0034_single_owner", "0033_private_boards", "0032_room_emotes", "0031_presence_typing",
			"0030_space_drive",
			"0029_pdf_positions",
			"0028_whiteboard",
			"0027_room_stream",
			"0026_shelf_order",
			"0025_radio_xsong",
			"0024_study_room",
			"0023_winter_garden",
			"0022_gallery_capacity",
			"0021_book_placement",
			"0020_room_interaction",
			"0019_room_slot_reassignment",
			"0018_live_library_presence",
			"0014_activity",
			"0012_collections",
			"0011_portfolio_controls",
			"0010_pdf_annotations",
			"0009_page_tracking",
			"0008_reading_status",
			"0007_edition_pdfs",
			"0006_indexes_and_handle_fix",
			"0005_profile_identity",
			"0004_reading_page",
			"0003_reader_portfolio",
			"0002_cover_attempts",
			"0001_shelf",
		} {
			script, err := migrations.Migrations.ReadFile("migrations/" + version + ".down.sql")
			if err == nil {
				if _, err := database.Exec(ctx, string(script)); err != nil {
					t.Errorf("cleanup %s.down.sql: %v", version, err)
				}
			}
		}
	})
	return database
}

func setupLifecycle(t *testing.T) phase4 {
	t.Helper()
	database := lifecycleDB(t)
	base, err := auth.BaseURL("https://auth.example")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", auth.UpstreamClient())
	if err != nil {
		t.Fatal(err)
	}
	handler := newHandler(database, proxy, verifyFunc(func(_ context.Context, token string) (string, error) {
		return token, nil
	}))
	return phase4{t: t, database: database, handler: handler}
}

type spaceFixtures struct {
	spaceID         uuid.UUID
	spacePath       string
	revision        string
	bookID          uuid.UUID
	trashedBookID   uuid.UUID
	editionID       uuid.UUID
	chapterID       uuid.UUID
	attachedCoverID uuid.UUID
	attachedKey     string
	attachedAttID   uuid.UUID
	legacyCoverID   uuid.UUID
	legacyKey       string
	stagedCoverID   uuid.UUID
	stagedKey       string
	stagedAttID     uuid.UUID
	pendingCovAttID uuid.UUID
	pendingCovLease time.Time
	failedCovAttID  uuid.UUID
	cleanedCovAttID uuid.UUID
	livePDFID       uuid.UUID
	livePDFAttID    uuid.UUID
	livePDFKey      string
	livePDFExpiry   time.Time
	retirePDFID     uuid.UUID
	retirePDFAttID  uuid.UUID
	retirePDFKey    string
	retirePDFExpiry time.Time
	pendPDFAttID    uuid.UUID
	pendPDFKey      string
	pendPDFExpiry   time.Time
	cleanPDFAttID   uuid.UUID
}

func seedRichSpace(t *testing.T, p phase4, owner, reader, former string) spaceFixtures {
	t.Helper()
	ctx := t.Context()
	space, spacePath := p.createSpace(owner)
	p.joinReader(spacePath, owner, reader)
	p.joinReader(spacePath, owner, former)

	// Create a book with chapters so tracking and chapter_checks exist.
	book := readJSON[books.Book](t, p.expect("POST", spacePath+"/books", owner, 201,
		draft("Dune", "OL893415W", "9780441172719", "OL7353617M", `{"title":"Book One"},{"title":"Book Two"}`)))
	bookPath := spacePath + "/books/" + book.ID.String()
	editionID := book.Editions[0].ID
	edition := readJSON[books.Edition](t, p.expect("GET", bookPath+"/editions/"+editionID.String(), owner, 200, ""))
	ch1 := edition.Chapters[0].ID
	ch2 := edition.Chapters[1].ID

	// Retire one chapter so retired chapter deletion is covered.
	if _, err := p.database.Exec(ctx, "UPDATE shelf.chapters SET retired_at = now() WHERE id = $1", ch2); err != nil {
		t.Fatal(err)
	}

	// Track progress for both reader and former member (including 0004 page_chapter_id).
	p.tracking(bookPath, reader, editionID, "0")
	p.tracking(bookPath, former, editionID, "0")
	if _, err := p.database.Exec(ctx, `UPDATE shelf.tracking SET page_chapter_id=$1, current_page=42
		WHERE space_id=$2 AND user_id=$3 AND book_id=$4`, ch1, space.ID, reader, book.ID); err != nil {
		t.Fatal(err)
	}
	p.expect("PUT", bookPath+"/editions/"+editionID.String()+"/chapters/"+ch1.String()+"/check", reader, 200,
		`{"checked":true,"version":"1","edition_version":"1"}`)
	p.expect("PUT", bookPath+"/editions/"+editionID.String()+"/chapters/"+ch1.String()+"/check", former, 200,
		`{"checked":true,"version":"1","edition_version":"1"}`)

	// Create an active invite and a revoked invite.
	p.issue(spacePath, owner, `{}`)
	revoked := p.issue(spacePath, owner, `{}`)
	p.expect("DELETE", spacePath+"/invites/"+revoked.ID.String(), owner, 204, "")

	// Depart the former member so left_at IS NOT NULL references are exercised.
	p.expect("POST", spacePath+"/leave", former, 204, "")

	// Create a second book and soft-delete it (trash) to verify trashed book + cover cleanup.
	trashed := readJSON[books.Book](t, p.expect("POST", spacePath+"/books", owner, 201,
		draft("Trashed Copy", "", "", "", `{"title":"Only"}`)))
	p.expect("POST", spacePath+"/books/"+trashed.ID.String()+"/delete", owner, 204, `{"version":"1"}`)

	// Covers:
	// 1. Attached cover with committed cover_attempts row.
	attachedID := uuid.New()
	attachedKey := fmt.Sprintf("covers/%s/%s.jpg", space.ID, attachedID)
	attachedURL := "https://covers.example/" + attachedKey
	pastStarted := time.Now().UTC().Add(-20 * time.Minute).Truncate(time.Microsecond)
	pastLease := pastStarted.Add(60 * time.Second)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes,created_at)
		VALUES ($1,$2,$3,$4,$5,'image/jpeg',1234,$6)`, attachedID, space.ID, owner, attachedKey, attachedURL, pastStarted); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.cover_attempts
		(id,subject,space_id,started_at,lease_expires_at,blob_path,public_url,reserved_bytes,billed_ops,state,cover_id,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,1234,1,'committed',$1,$4)`,
		attachedID, owner, space.ID, pastStarted, pastLease, attachedKey, attachedURL); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(ctx, `UPDATE shelf.books SET cover_id=$1 WHERE id=$2`, attachedID, book.ID); err != nil {
		t.Fatal(err)
	}

	// 2. Legacy cover attached to trashed book with NO prior cover_attempts row.
	legacyID := uuid.New()
	legacyKey := fmt.Sprintf("covers/%s/%s.jpg", space.ID, legacyID)
	legacyURL := "https://covers.example/" + legacyKey
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes,created_at)
		VALUES ($1,$2,$3,$4,$5,'image/jpeg',2345,$6)`, legacyID, space.ID, former, legacyKey, legacyURL, pastStarted); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(ctx, `UPDATE shelf.books SET cover_id=$1 WHERE id=$2`, legacyID, trashed.ID); err != nil {
		t.Fatal(err)
	}

	// 3. Staged (unattached) cover with committed cover_attempts row.
	stagedID := uuid.New()
	stagedKey := fmt.Sprintf("covers/%s/%s.jpg", space.ID, stagedID)
	stagedURL := "https://covers.example/" + stagedKey
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes,created_at)
		VALUES ($1,$2,$3,$4,$5,'image/webp',3456,$6)`, stagedID, space.ID, owner, stagedKey, stagedURL, pastStarted); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.cover_attempts
		(id,subject,space_id,started_at,lease_expires_at,blob_path,public_url,reserved_bytes,billed_ops,state,cover_id,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,3456,1,'committed',$1,$4)`,
		stagedID, owner, space.ID, pastStarted, pastLease, stagedKey, stagedURL); err != nil {
		t.Fatal(err)
	}

	// 4. Pending cover_attempts row (in-flight upload lease in the future, no covers row).
	pendingCovID := uuid.New()
	pendingCovKey := fmt.Sprintf("covers/%s/%s.jpg", space.ID, pendingCovID)
	futureLease := time.Now().UTC().Add(5 * time.Minute).Truncate(time.Microsecond)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.cover_attempts
		(id,subject,space_id,started_at,lease_expires_at,blob_path,reserved_bytes,billed_ops,state)
		VALUES ($1,$2,$3,now(),$4,$5,500000,1,'pending')`,
		pendingCovID, owner, space.ID, futureLease, pendingCovKey); err != nil {
		t.Fatal(err)
	}

	// 5. Already-failed and already-cleaned cover_attempts rows (must stay unchanged).
	failedCovID := uuid.New()
	cleanedCovID := uuid.New()
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.cover_attempts
		(id,subject,space_id,started_at,lease_expires_at,blob_path,reserved_bytes,billed_ops,state,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,100,0,'failed',$4),
		       ($7,$2,$3,$4,$5,$8,200,1,'cleaned',$4)`,
		failedCovID, owner, space.ID, pastStarted, pastLease, fmt.Sprintf("covers/%s/%s.jpg", space.ID, failedCovID),
		cleanedCovID, fmt.Sprintf("covers/%s/%s.jpg", space.ID, cleanedCovID)); err != nil {
		t.Fatal(err)
	}

	// PDFs:
	makeDigest := func(s string) string {
		sum := sha256.Sum256([]byte(s))
		return hex.EncodeToString(sum[:])
	}

	// 1. Live PDF uploaded by former member (exercises FK to shelf.members + cleanup trigger).
	livePDFAttID := uuid.New()
	livePDFKey := pdfs.ObjectKey(space.ID, livePDFAttID)
	livePDFCreated := time.Now().UTC().Add(-2 * time.Minute).Truncate(time.Microsecond)
	livePDFExpiry := time.Now().UTC().Add(3 * time.Minute).Truncate(time.Microsecond)
	livePDFDigest := makeDigest(livePDFKey)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,1024,'live.pdf',$8,$8,$9,'committed',$8)`,
		livePDFAttID, space.ID, book.ID, editionID, former, livePDFKey, livePDFDigest, livePDFCreated, livePDFExpiry); err != nil {
		t.Fatal(err)
	}
	var livePDFID uuid.UUID
	if err := p.database.QueryRow(ctx, `INSERT INTO shelf.edition_pdfs
		(space_id,book_id,edition_id,attempt_id,storage_key,storage_etag,sha256,byte_size,page_count,original_filename,uploaded_by,legal_attested_at)
		VALUES ($1,$2,$3,$4,$5,'"etag-live"',$6,1024,10,'live.pdf',$7,$8) RETURNING id`,
		space.ID, book.ID, editionID, livePDFAttID, livePDFKey, livePDFDigest, former, livePDFCreated).Scan(&livePDFID); err != nil {
		t.Fatal(err)
	}

	// 2. Retiring PDF (already cleanup_needed) on the trashed book's edition.
	trashedEditionID := trashed.Editions[0].ID
	retirePDFAttID := uuid.New()
	retirePDFKey := pdfs.ObjectKey(space.ID, retirePDFAttID)
	retirePDFCreated := time.Now().UTC().Add(-5 * time.Minute).Truncate(time.Microsecond)
	retirePDFExpiry := time.Now().UTC().Add(1 * time.Minute).Truncate(time.Microsecond)
	retirePDFDigest := makeDigest(retirePDFKey)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,2048,'retiring.pdf',$8,$8,$9,'cleanup_needed',$8)`,
		retirePDFAttID, space.ID, trashed.ID, trashedEditionID, owner, retirePDFKey, retirePDFDigest, retirePDFCreated, retirePDFExpiry); err != nil {
		t.Fatal(err)
	}
	var retirePDFID uuid.UUID
	if err := p.database.QueryRow(ctx, `INSERT INTO shelf.edition_pdfs
		(space_id,book_id,edition_id,attempt_id,storage_key,storage_etag,sha256,byte_size,page_count,original_filename,uploaded_by,legal_attested_at,retiring_at)
		VALUES ($1,$2,$3,$4,$5,'"etag-retire"',$6,2048,20,'retiring.pdf',$7,$8,$8) RETURNING id`,
		space.ID, trashed.ID, trashedEditionID, retirePDFAttID, retirePDFKey, retirePDFDigest, owner, retirePDFCreated).Scan(&retirePDFID); err != nil {
		t.Fatal(err)
	}

	// 3. Pending PDF upload attempt (no edition_pdfs row yet, future expires_at).
	pendPDFAttID := uuid.New()
	pendPDFKey := pdfs.ObjectKey(space.ID, pendPDFAttID)
	pendPDFExpiry := time.Now().UTC().Add(4 * time.Minute).Truncate(time.Microsecond)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state)
		VALUES ($1,$2,$3,$4,$5,$6,$7,4096,'pending.pdf',now(),now(),$8,'pending')`,
		pendPDFAttID, space.ID, book.ID, editionID, owner, pendPDFKey, makeDigest(pendPDFKey), pendPDFExpiry); err != nil {
		t.Fatal(err)
	}

	// 4. Already-cleaned PDF upload attempt (must stay cleaned).
	cleanPDFAttID := uuid.New()
	cleanPDFKey := pdfs.ObjectKey(space.ID, cleanPDFAttID)
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.pdf_upload_attempts
		(id,space_id,book_id,edition_id,uploaded_by,storage_key,sha256,byte_size,original_filename,legal_attested_at,created_at,expires_at,state,finished_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,512,'cleaned.pdf',$8,$8,$9,'cleaned',$8)`,
		cleanPDFAttID, space.ID, book.ID, editionID, owner, cleanPDFKey, makeDigest(cleanPDFKey), pastStarted, pastLease); err != nil {
		t.Fatal(err)
	}

	latest := readJSON[spaces.Space](t, p.expect("GET", spacePath, owner, 200, ""))
	return spaceFixtures{
		spaceID:         space.ID,
		spacePath:       spacePath,
		revision:        latest.Revision,
		bookID:          book.ID,
		trashedBookID:   trashed.ID,
		editionID:       editionID,
		chapterID:       ch1,
		attachedCoverID: attachedID,
		attachedKey:     attachedKey,
		attachedAttID:   attachedID,
		legacyCoverID:   legacyID,
		legacyKey:       legacyKey,
		stagedCoverID:   stagedID,
		stagedKey:       stagedKey,
		stagedAttID:     stagedID,
		pendingCovAttID: pendingCovID,
		pendingCovLease: futureLease,
		failedCovAttID:  failedCovID,
		cleanedCovAttID: cleanedCovID,
		livePDFID:       livePDFID,
		livePDFAttID:    livePDFAttID,
		livePDFKey:      livePDFKey,
		livePDFExpiry:   livePDFExpiry,
		retirePDFID:     retirePDFID,
		retirePDFAttID:  retirePDFAttID,
		retirePDFKey:    retirePDFKey,
		retirePDFExpiry: retirePDFExpiry,
		pendPDFAttID:    pendPDFAttID,
		pendPDFKey:      pendPDFKey,
		pendPDFExpiry:   pendPDFExpiry,
		cleanPDFAttID:   cleanPDFAttID,
	}
}

// @tier durable
func TestSpaceDeletionAuthRevisionAndValidation(t *testing.T) {
	p := setupLifecycle(t)
	p.profiles("owner", "admin", "former", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "admin")
	p.joinReader(path, "owner", "former")
	// Non-owner with all five content flags still cannot delete the space.
	p.expect("PATCH", path+"/members/admin", "owner", 200, memberPatch("1", false, true, true, true, true, true))
	p.expect("POST", path+"/leave", "former", 204, "")
	current := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))

	// Unauthenticated request returns 401.
	unauth := httptest.NewRequest("DELETE", path+"?revision="+current.Revision, nil)
	unauth.Host = "shelf.example"
	unauthOut := httptest.NewRecorder()
	p.handler.ServeHTTP(unauthOut, unauth)
	if unauthOut.Code != 401 {
		t.Fatalf("unauthenticated DELETE = %d, want 401: %s", unauthOut.Code, unauthOut.Body)
	}
	failure(t, unauthOut, "unauthenticated")

	// Malformed spaceId and query string return 400.
	failure(t, p.expect("DELETE", spaceRoot+"/not-a-uuid?revision=1", "owner", 400, ""), "malformed")
	failure(t, p.expect("DELETE", path+"?%ZZ", "owner", 400, ""), "malformed")

	// Missing, duplicated, and invalid revision values return 422.
	for _, query := range []string{"", "?revision=", "?revision=0", "?revision=-1", "?revision=01", "?revision=abc", "?revision=1&revision=1"} {
		errOut := failure(t, p.expect("DELETE", path+query, "owner", 422, ""), "invalid_input")
		if errOut.Code != "invalid_input" {
			t.Fatalf("query %q got %+v", query, errOut)
		}
	}

	// Outsider and departed member return 404; non-owner member returns 403.
	failure(t, p.expect("DELETE", path+"?revision="+current.Revision, "outsider", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", path+"?revision="+current.Revision, "former", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", path+"?revision="+current.Revision, "admin", 403, ""), "forbidden")

	// Stale revision returns 409 with current_version.
	staleOut := p.expect("DELETE", path+"?revision=1", "owner", 409, "")
	stale := readJSON[struct {
		Error struct {
			Code    string `json:"code"`
			Details struct {
				Current string `json:"current_version"`
			} `json:"details"`
		} `json:"error"`
	}](t, staleOut).Error
	if stale.Code != "stale_version" || stale.Details.Current != current.Revision {
		t.Fatalf("stale error = %+v, want stale_version %q", stale, current.Revision)
	}

	// Space still exists after all rejected attempts.
	var count int
	if err := p.database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.spaces WHERE id=$1", space.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("space missing after rejected deletes: count=%d err=%v", count, err)
	}
}

// @tier durable
func TestSpaceDeletionCommitAndCleanupLedgers(t *testing.T) {
	p := setupLifecycle(t)
	ctx := t.Context()
	p.profiles("owner", "reader", "former")

	target := seedRichSpace(t, p, "owner", "reader", "former")
	sibling := seedRichSpace(t, p, "owner", "reader", "former")

	res := p.expect("DELETE", target.spacePath+"?revision="+target.revision, "owner", 204, "")
	if res.Body.Len() != 0 {
		t.Fatalf("DELETE returned unexpected body: %q", res.Body.String())
	}

	// Every row scoped to target must be removed.
	for table, query := range map[string]string{
		"spaces":         "SELECT count(*) FROM shelf.spaces WHERE id=$1",
		"members":        "SELECT count(*) FROM shelf.members WHERE space_id=$1",
		"invites":        "SELECT count(*) FROM shelf.invites WHERE space_id=$1",
		"covers":         "SELECT count(*) FROM shelf.covers WHERE space_id=$1",
		"books":          "SELECT count(*) FROM shelf.books WHERE space_id=$1",
		"editions":       "SELECT count(*) FROM shelf.editions WHERE space_id=$1",
		"edition_pdfs":   "SELECT count(*) FROM shelf.edition_pdfs WHERE space_id=$1",
		"tracking":       "SELECT count(*) FROM shelf.tracking WHERE space_id=$1",
		"chapter_checks": "SELECT count(*) FROM shelf.chapter_checks WHERE space_id=$1",
	} {
		var count int
		if err := p.database.QueryRow(ctx, query, target.spaceID).Scan(&count); err != nil || count != 0 {
			t.Fatalf("target %s count = %d (err=%v), want 0", table, count, err)
		}
	}
	var targetChapters int
	if err := p.database.QueryRow(ctx, `SELECT count(*) FROM shelf.chapters WHERE edition_id=$1`, target.editionID).Scan(&targetChapters); err != nil || targetChapters != 0 {
		t.Fatalf("target chapters count = %d (err=%v), want 0", targetChapters, err)
	}

	// Cover cleanup ledger assertions.
	checkCoverAttempt := func(byColumn, arg any, wantState string, wantFinished bool, checkLease *time.Time) {
		t.Helper()
		var state string
		var coverID *uuid.UUID
		var finished *time.Time
		var lease time.Time
		q := fmt.Sprintf("SELECT state, cover_id, finished_at, lease_expires_at FROM shelf.cover_attempts WHERE %s=$1", byColumn)
		if err := p.database.QueryRow(ctx, q, arg).Scan(&state, &coverID, &finished, &lease); err != nil {
			t.Fatalf("query cover_attempt %v=%v: %v", byColumn, arg, err)
		}
		if state != wantState || coverID != nil || (finished != nil) != wantFinished {
			t.Fatalf("cover_attempt %v=%v got state=%q coverID=%v finished=%v", byColumn, arg, state, coverID, finished)
		}
		if checkLease != nil && !lease.Equal(*checkLease) {
			t.Fatalf("cover_attempt %v=%v lease=%v, want preserved %v", byColumn, arg, lease, *checkLease)
		}
	}
	checkCoverAttempt("id", target.attachedAttID, "cleanup_needed", true, nil)
	checkCoverAttempt("blob_path", target.legacyKey, "cleanup_needed", true, nil)
	checkCoverAttempt("id", target.stagedAttID, "cleanup_needed", true, nil)
	checkCoverAttempt("id", target.pendingCovAttID, "cleanup_needed", true, &target.pendingCovLease)
	checkCoverAttempt("id", target.failedCovAttID, "failed", true, nil)
	checkCoverAttempt("id", target.cleanedCovAttID, "cleaned", true, nil)

	// PDF cleanup ledger assertions.
	checkPDFAttempt := func(id uuid.UUID, wantState string, wantFinished bool, wantExpiry *time.Time) {
		t.Helper()
		var state string
		var finished *time.Time
		var expiry time.Time
		if err := p.database.QueryRow(ctx, `SELECT state, finished_at, expires_at FROM shelf.pdf_upload_attempts WHERE id=$1`, id).
			Scan(&state, &finished, &expiry); err != nil {
			t.Fatalf("query pdf_upload_attempt %s: %v", id, err)
		}
		if state != wantState || (finished != nil) != wantFinished {
			t.Fatalf("pdf_upload_attempt %s got state=%q finished=%v, want state=%q finished=%t", id, state, finished, wantState, wantFinished)
		}
		if wantExpiry != nil && !expiry.Equal(*wantExpiry) {
			t.Fatalf("pdf_upload_attempt %s expires_at=%v, want preserved %v", id, expiry, *wantExpiry)
		}
	}
	checkPDFAttempt(target.livePDFAttID, "cleanup_needed", true, &target.livePDFExpiry)
	checkPDFAttempt(target.retirePDFAttID, "cleanup_needed", true, &target.retirePDFExpiry)
	checkPDFAttempt(target.pendPDFAttID, "cleanup_needed", true, &target.pendPDFExpiry)
	checkPDFAttempt(target.cleanPDFAttID, "cleaned", true, nil)

	// Verify cover cleanup worker settles past-grace rows and preserves unexpired lease.
	deletedCovers := make(map[string]int)
	deleteCoverFn := func(_ context.Context, key string) error {
		deletedCovers[key]++
		return nil
	}
	var legacyAttID uuid.UUID
	if err := p.database.QueryRow(ctx, "SELECT id FROM shelf.cover_attempts WHERE blob_path=$1", target.legacyKey).Scan(&legacyAttID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{target.attachedAttID, legacyAttID, target.stagedAttID} {
		cleaned, err := covers.CleanupAttempt(ctx, p.database, deleteCoverFn, id)
		if err != nil || !cleaned {
			t.Fatalf("covers.CleanupAttempt(%s) = (%t, %v), want (true, nil)", id, cleaned, err)
		}
	}
	if deletedCovers[target.attachedKey] != 1 || deletedCovers[target.legacyKey] != 1 || deletedCovers[target.stagedKey] != 1 {
		t.Fatalf("unexpected deleted cover keys: %+v", deletedCovers)
	}
	// Pending cover lease is still in the future, so CleanupAttempt must skip it.
	if cleaned, err := covers.CleanupAttempt(ctx, p.database, deleteCoverFn, target.pendingCovAttID); err != nil || cleaned {
		t.Fatalf("pending cover CleanupAttempt = (%t, %v), want (false, nil)", cleaned, err)
	}

	// Verify PDF cleanup worker deletes target objects within grace without settling,
	// ignores sibling, and settles target rows once past CleanupGrace.
	deletedPDFs := make(map[string]int)
	deletePDFFn := func(_ context.Context, key string) error {
		deletedPDFs[key]++
		return nil
	}
	cleaned, err := pdfs.CleanExpired(ctx, p.database, deletePDFFn)
	if err != nil || cleaned != 0 {
		t.Fatalf("grace pdfs.CleanExpired = (%d, %v), want (0, nil)", cleaned, err)
	}
	for _, wantKey := range []string{target.livePDFKey, target.retirePDFKey, target.pendPDFKey} {
		if deletedPDFs[wantKey] != 1 {
			t.Fatalf("expected PDF key %s deleted once during grace sweep, got %+v", wantKey, deletedPDFs)
		}
	}
	for _, forbiddenKey := range []string{sibling.livePDFKey, sibling.pendPDFKey} {
		if deletedPDFs[forbiddenKey] != 0 {
			t.Fatalf("sibling PDF key %s must not be deleted during grace sweep: %+v", forbiddenKey, deletedPDFs)
		}
	}
	// Sibling's pre-existing retiring PDF is swept within grace but remains cleanup_needed.
	if deletedPDFs[sibling.retirePDFKey] != 1 {
		t.Fatalf("expected sibling pre-existing retiring PDF key %s swept once, got %+v", sibling.retirePDFKey, deletedPDFs)
	}
	checkPDFAttempt(sibling.retirePDFAttID, "cleanup_needed", true, &sibling.retirePDFExpiry)
	// Move target PDF attempts past CleanupGrace and sweep again.
	if _, err := p.database.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
		SET created_at = now() - interval '30 minutes', expires_at = now() - interval '20 minutes'
		WHERE space_id = $1 AND state = 'cleanup_needed'`, target.spaceID); err != nil {
		t.Fatal(err)
	}
	cleaned, err = pdfs.CleanExpired(ctx, p.database, deletePDFFn)
	if err != nil || cleaned != 3 {
		t.Fatalf("post-grace pdfs.CleanExpired = (%d, %v), want (3, nil)", cleaned, err)
	}
	checkPDFAttempt(target.livePDFAttID, "cleaned", true, nil)
	checkPDFAttempt(target.retirePDFAttID, "cleaned", true, nil)
	checkPDFAttempt(target.pendPDFAttID, "cleaned", true, nil)

	// Sibling space and its committed cover/PDF data remain completely intact.
	var siblingSpaces, siblingCovers, siblingPDFs int
	if err := p.database.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM shelf.spaces WHERE id=$1),
		(SELECT count(*) FROM shelf.covers WHERE space_id=$1),
		(SELECT count(*) FROM shelf.edition_pdfs WHERE space_id=$1)`, sibling.spaceID).
		Scan(&siblingSpaces, &siblingCovers, &siblingPDFs); err != nil ||
		siblingSpaces != 1 || siblingCovers != 3 || siblingPDFs != 2 {
		t.Fatalf("sibling space altered: spaces=%d covers=%d pdfs=%d err=%v", siblingSpaces, siblingCovers, siblingPDFs, err)
	}
	checkPDFAttempt(sibling.livePDFAttID, "committed", true, &sibling.livePDFExpiry)
	checkPDFAttempt(sibling.pendPDFAttID, "pending", false, &sibling.pendPDFExpiry)

	// Repeating GET or DELETE returns 404 unavailable.
	failure(t, p.expect("GET", target.spacePath, "owner", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", target.spacePath+"?revision="+target.revision, "owner", 404, ""), "unavailable")
}

// @tier durable
func TestSpaceDeletionRollbackRestoresRowsAndLedgers(t *testing.T) {
	p := setupLifecycle(t)
	ctx := t.Context()
	p.profiles("owner", "reader", "former")

	for _, table := range []string{"shelf.edition_pdfs", "shelf.spaces"} {
		t.Run("fail_on_"+strings.TrimPrefix(table, "shelf."), func(t *testing.T) {
			p.t = t
			fx := seedRichSpace(t, p, "owner", "reader", "former")

			fnName := "shelf.test_abort_delete_" + strings.TrimPrefix(table, "shelf.")
			if _, err := p.database.Exec(ctx, fmt.Sprintf(`
				CREATE OR REPLACE FUNCTION %s() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN
					RAISE EXCEPTION 'simulated delete failure on %s';
				END;
				$$;
				CREATE TRIGGER test_abort_delete BEFORE DELETE ON %s
					FOR EACH ROW EXECUTE FUNCTION %s();`, fnName, table, table, fnName)); err != nil {
				t.Fatal(err)
			}

			failure(t, p.expect("DELETE", fx.spacePath+"?revision="+fx.revision, "owner", 500, ""), "internal_error")

			if _, err := p.database.Exec(ctx, fmt.Sprintf("DROP TRIGGER test_abort_delete ON %s; DROP FUNCTION %s();", table, fnName)); err != nil {
				t.Fatal(err)
			}

			// Space and all child rows must still exist.
			var spaceCount, bookCount, coverCount, pdfCount, memberCount, inviteCount, trackCount, checkCount int
			if err := p.database.QueryRow(ctx, `SELECT
				(SELECT count(*) FROM shelf.spaces WHERE id=$1),
				(SELECT count(*) FROM shelf.books WHERE space_id=$1),
				(SELECT count(*) FROM shelf.covers WHERE space_id=$1),
				(SELECT count(*) FROM shelf.edition_pdfs WHERE space_id=$1),
				(SELECT count(*) FROM shelf.members WHERE space_id=$1),
				(SELECT count(*) FROM shelf.invites WHERE space_id=$1),
				(SELECT count(*) FROM shelf.tracking WHERE space_id=$1),
				(SELECT count(*) FROM shelf.chapter_checks WHERE space_id=$1)`, fx.spaceID).
				Scan(&spaceCount, &bookCount, &coverCount, &pdfCount, &memberCount, &inviteCount, &trackCount, &checkCount); err != nil {
				t.Fatal(err)
			}
			if spaceCount != 1 || bookCount != 2 || coverCount != 3 || pdfCount != 2 ||
				memberCount != 3 || inviteCount != 4 || trackCount != 2 || checkCount != 2 {
				t.Fatalf("rollback lost rows: space=%d books=%d covers=%d pdfs=%d members=%d invites=%d tracking=%d checks=%d",
					spaceCount, bookCount, coverCount, pdfCount, memberCount, inviteCount, trackCount, checkCount)
			}

			// Cover cleanup ledger must be rolled back completely.
			var attachedState string
			var attachedCoverID *uuid.UUID
			if err := p.database.QueryRow(ctx, `SELECT state, cover_id FROM shelf.cover_attempts WHERE id=$1`, fx.attachedAttID).
				Scan(&attachedState, &attachedCoverID); err != nil || attachedState != "committed" || attachedCoverID == nil || *attachedCoverID != fx.attachedCoverID {
				t.Fatalf("attached cover_attempt not rolled back: state=%q coverID=%v err=%v", attachedState, attachedCoverID, err)
			}
			var legacyAttempts int
			if err := p.database.QueryRow(ctx, `SELECT count(*) FROM shelf.cover_attempts WHERE blob_path=$1`, fx.legacyKey).Scan(&legacyAttempts); err != nil || legacyAttempts != 0 {
				t.Fatalf("legacy cover_attempt escaped rollback: count=%d err=%v", legacyAttempts, err)
			}
			var pendCovState string
			var pendCovFinished *time.Time
			if err := p.database.QueryRow(ctx, `SELECT state, finished_at FROM shelf.cover_attempts WHERE id=$1`, fx.pendingCovAttID).
				Scan(&pendCovState, &pendCovFinished); err != nil || pendCovState != "pending" || pendCovFinished != nil {
				t.Fatalf("pending cover_attempt not rolled back: state=%q finished=%v err=%v", pendCovState, pendCovFinished, err)
			}

			// PDF cleanup ledger must be rolled back completely.
			var livePDFState string
			var pendPDFState string
			var pendPDFFinished *time.Time
			if err := p.database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, fx.livePDFAttID).Scan(&livePDFState); err != nil || livePDFState != "committed" {
				t.Fatalf("live pdf_upload_attempt not rolled back: state=%q err=%v", livePDFState, err)
			}
			if err := p.database.QueryRow(ctx, `SELECT state, finished_at FROM shelf.pdf_upload_attempts WHERE id=$1`, fx.pendPDFAttID).
				Scan(&pendPDFState, &pendPDFFinished); err != nil || pendPDFState != "pending" || pendPDFFinished != nil {
				t.Fatalf("pending pdf_upload_attempt not rolled back: state=%q finished=%v err=%v", pendPDFState, pendPDFFinished, err)
			}

			// After clearing the fault, deletion succeeds.
			p.expect("DELETE", fx.spacePath+"?revision="+fx.revision, "owner", 204, "")
		})
	}
}

// @tier durable
func TestSpaceDeletionConcurrency(t *testing.T) {
	p := setupLifecycle(t)
	p.profiles("owner")

	t.Run("double_delete", func(t *testing.T) {
		p.t = t
		_, path := p.createSpace("owner")
		results := raceRequests(
			func() *httptest.ResponseRecorder { return p.request("DELETE", path+"?revision=1", "owner", "") },
			func() *httptest.ResponseRecorder { return p.request("DELETE", path+"?revision=1", "owner", "") },
		)
		deleted, unavailable := 0, 0
		for _, out := range results {
			switch out.Code {
			case 204:
				deleted++
			case 404:
				failure(t, out, "unavailable")
				unavailable++
			default:
				t.Fatalf("unexpected double-delete status %d: %s", out.Code, out.Body)
			}
		}
		if deleted != 1 || unavailable != 1 {
			t.Fatalf("double-delete got %d deleted and %d unavailable", deleted, unavailable)
		}
	})

	t.Run("delete_vs_rename", func(t *testing.T) {
		p.t = t
		_, path := p.createSpace("owner")
		results := raceRequests(
			func() *httptest.ResponseRecorder { return p.request("DELETE", path+"?revision=1", "owner", "") },
			func() *httptest.ResponseRecorder {
				return p.request("PATCH", path, "owner", `{"name":"Renamed","revision":"1"}`)
			},
		)
		delCode, renameCode := results[0].Code, results[1].Code
		switch {
		case delCode == 204 && renameCode == 404:
			failure(t, results[1], "unavailable")
		case delCode == 409 && renameCode == 200:
			failure(t, results[0], "stale_version")
		default:
			t.Fatalf("unexpected delete/rename race: delete=%d (%s) rename=%d (%s)",
				delCode, results[0].Body, renameCode, results[1].Body)
		}
	})
}
