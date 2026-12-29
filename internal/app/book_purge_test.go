package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type purgeConfirmResp struct {
	Error struct {
		Code    string `json:"code"`
		Details struct {
			AffectedCount   int    `json:"affected_count"`
			AffectedReaders int    `json:"affected_readers"`
			EditionsCount   int    `json:"editions_count"`
			PDFsCount       int    `json:"pdfs_count"`
			Digest          string `json:"digest"`
		} `json:"details"`
	} `json:"error"`
}

func seedDriveEditionPDF(t *testing.T, p phase4, spaceID, bookID, editionID uuid.UUID, uploader, ownerID, fileID string) uuid.UUID {
	t.Helper()
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.drive_spaces (space_id, owner_id, google_id, folder_id, credential)
		VALUES ($1, $2, 'g-owner', $3, '\x01'::bytea)
		ON CONFLICT (space_id) DO NOTHING`, spaceID, ownerID, "folder-"+spaceID.String()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		if _, err := p.database.Exec(bg, `DELETE FROM shelf.edition_pdfs WHERE space_id=$1 AND storage_etag LIKE 'drive:%'`, spaceID); err != nil {
			t.Error(err)
		}
		if _, err := p.database.Exec(bg, `DELETE FROM shelf.drive_grants WHERE space_id=$1`, spaceID); err != nil {
			t.Error(err)
		}
		if _, err := p.database.Exec(bg, `DELETE FROM shelf.drive_files WHERE file_id=$1`, fileID); err != nil {
			t.Error(err)
		}
		if _, err := p.database.Exec(bg, `DELETE FROM shelf.drive_spaces WHERE space_id=$1`, spaceID); err != nil {
			t.Error(err)
		}
	})
	attemptID := uuid.New()
	key := fmt.Sprintf("pdfs/%s/%s.pdf", spaceID, attemptID)
	sum := sha256.Sum256([]byte(attemptID.String()))
	sha := hex.EncodeToString(sum[:])
	attestedAt := time.Now().UTC().Truncate(time.Microsecond)
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.pdf_upload_attempts
		(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
		 original_filename, legal_attested_at, created_at, expires_at, state, finished_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 2048, 'drive-book.pdf', $8::timestamptz, $8::timestamptz, $8::timestamptz+interval '10 minutes', 'committed', $8::timestamptz)`,
		attemptID, spaceID, bookID, editionID, uploader, key, sha, attestedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.edition_pdfs
		(space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
		 byte_size, page_count, original_filename, uploaded_by, legal_attested_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 2048, 25, 'drive-book.pdf', $8, $9)`,
		spaceID, bookID, editionID, attemptID, key, "drive:"+fileID, sha, uploader, attestedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.drive_grants
		(space_id, file_id, member_id, permission_id, managed, revoke)
		VALUES ($1, $2, $3, $4, true, false)`,
		spaceID, fileID, uploader, "perm-"+fileID); err != nil {
		t.Fatal(err)
	}
	return attemptID
}

// @tier durable
func TestGlobalBookDeleteEditorPlusAuthorization(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "deleter", "reader", "viewer", "outsider")
	space, path := p.createSpace("owner")
	for _, user := range []string{"editor", "deleter", "reader", "viewer"} {
		p.joinReader(path, "owner", user)
	}
	// Editor has can_edit_books=true and can_delete_books=false.
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, true, true, false, false, true))
	// Deleter has only can_delete_books=true.
	p.expect("PATCH", path+"/members/deleter", "owner", 200, memberPatch("1", false, false, false, true, false, false))
	// Viewer has no flags at all.
	p.expect("PATCH", path+"/members/viewer", "owner", 200, memberPatch("1", false, false, false, false, false, false))

	bLive := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Live Purge", "Author A", nil)))
	bTrash := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Trash Flow", "Author B", nil)))
	bDeleteTab := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Deleter Purge", "Author C", nil)))

	// Readers, viewers, and outsiders cannot delete, purge, view trash, or restore.
	for _, denied := range []struct {
		user   string
		status int
		code   string
	}{
		{"reader", 403, "forbidden"},
		{"viewer", 403, "forbidden"},
		{"outsider", 404, "unavailable"},
	} {
		failure(t, p.expect("POST", path+"/books/"+bLive.ID.String()+"/delete", denied.user, denied.status, `{"version":"1"}`), denied.code)
		failure(t, p.expect("POST", path+"/books/"+bLive.ID.String()+"/purge", denied.user, denied.status, `{"version":"1"}`), denied.code)
		failure(t, p.expect("GET", path+"/trash", denied.user, denied.status, ""), denied.code)
		failure(t, p.expect("DELETE", path+"/trash?revision=1", denied.user, denied.status, ""), denied.code)
		failure(t, p.expect("DELETE", path+"/trash/"+bLive.ID.String()+"?version=1", denied.user, denied.status, ""), denied.code)
		failure(t, p.expect("POST", path+"/books/"+bLive.ID.String()+"/restore", denied.user, denied.status, `{"version":"1"}`), denied.code)
	}

	// Editor (without can_delete_books) can soft-delete, inspect trash, see deleted_match, and restore.
	p.expect("POST", path+"/books/"+bTrash.ID.String()+"/delete", "editor", 204, `{"version":"1"}`)
	trash := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "editor", 200, ""))
	if trash.TotalCount != 1 || trash.Items[0].ID != bTrash.ID {
		t.Fatalf("editor did not see trashed book: %+v", trash)
	}
	failure(t, p.expect("POST", path+"/books", "editor", 409, draftWithCover("Trash Flow", "Author B", nil)), "deleted_match")
	p.expect("POST", path+"/books/"+bTrash.ID.String()+"/restore", "editor", 200, `{"version":"2"}`)

	// Editor can directly purge a live book via 2-step confirmation.
	unconfirmed := readJSON[purgeConfirmResp](t, p.expect("POST", path+"/books/"+bLive.ID.String()+"/purge", "editor", 409, `{"version":"1"}`))
	if unconfirmed.Error.Code != "confirmation_required" || unconfirmed.Error.Details.Digest == "" {
		t.Fatalf("unexpected unconfirmed purge response: %+v", unconfirmed)
	}
	purged := readJSON[books.PurgeResult](t, p.expect("POST", path+"/books/"+bLive.ID.String()+"/purge", "editor", 200,
		fmt.Sprintf(`{"version":"1","confirm_digest":%q}`, unconfirmed.Error.Details.Digest)))
	if purged.DeletedBookID != bLive.ID || purged.WasTrashed {
		t.Fatalf("unexpected editor purge result: %+v", purged)
	}

	// Deleter (without can_edit_books) can also purge globally.
	delConfirm := readJSON[purgeConfirmResp](t, p.expect("POST", path+"/books/"+bDeleteTab.ID.String()+"/purge", "deleter", 409, `{"version":"1"}`))
	p.expect("POST", path+"/books/"+bDeleteTab.ID.String()+"/purge", "deleter", 200,
		fmt.Sprintf(`{"version":"1","confirm_digest":%q}`, delConfirm.Error.Details.Digest))

	// Editor can also purge a trashed book directly via /purge.
	p.expect("POST", path+"/books/"+bTrash.ID.String()+"/delete", "editor", 204, `{"version":"3"}`)
	trashedConfirm := readJSON[purgeConfirmResp](t, p.expect("POST", path+"/books/"+bTrash.ID.String()+"/purge", "editor", 409, `{"version":"4"}`))
	trashedPurged := readJSON[books.PurgeResult](t, p.expect("POST", path+"/books/"+bTrash.ID.String()+"/purge", "editor", 200,
		fmt.Sprintf(`{"version":"4","confirm_digest":%q}`, trashedConfirm.Error.Details.Digest)))
	var count int
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.activity_events WHERE space_id=$1 AND book_id IS NULL AND kind='book_trashed' AND payload->>'deleted_book_id'=$2`, space.ID, bTrash.ID.String()).Scan(&count); err != nil || count != 2 {
		t.Fatalf("trash history after purge: %d, %v", count, err)
	}
	if !trashedPurged.WasTrashed {
		t.Fatalf("expected was_trashed=true when purging trashed book, got %+v", trashedPurged)
	}
}

// @tier durable
func TestGlobalBookPurgeImpactAndDigestValidation(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader1", "former")
	space, path := p.createSpace("owner")
	_, otherPath := p.createSpace("owner")
	for _, user := range []string{"editor", "reader1", "former"} {
		p.joinReader(path, "owner", user)
	}
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, true, true, false, false, true))

	book := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Impact Book", "Ada", nil)))
	ed2 := readJSON[books.Edition](t, p.expect("POST", path+"/books/"+book.ID.String()+"/editions", "owner", 201, baseEdition))
	bookPath := path + "/books/" + book.ID.String()
	// Adding ed2 bumped book version to 2.
	p.tracking(bookPath, "owner", book.Editions[0].ID, "0")
	p.tracking(bookPath, "reader1", ed2.ID, "0")
	p.tracking(bookPath, "former", book.Editions[0].ID, "0")
	p.expect("POST", path+"/leave", "former", 204, "")

	// One retired PDF + one live PDF on the book.
	seedEditionPDF(t, p, space.ID, book.ID, book.Editions[0].ID, "owner", true)
	seedEditionPDF(t, p, space.ID, book.ID, ed2.ID, "owner", false)

	// Unauthenticated -> 401
	unauth := httptest.NewRequest(http.MethodPost, bookPath+"/purge", nil)
	unauth.Host = "shelf.example"
	unauthRec := httptest.NewRecorder()
	p.handler.ServeHTTP(unauthRec, unauth)
	if unauthRec.Code != 401 {
		t.Fatalf("unauthenticated purge = %d, want 401", unauthRec.Code)
	}

	// Malformed ID, invalid version, missing/cross-space book, stale version.
	failure(t, p.expect("POST", path+"/books/not-a-uuid/purge", "editor", 400, `{"version":"1"}`), "malformed")
	failure(t, p.expect("POST", bookPath+"/purge", "editor", 422, `{"version":""}`), "invalid_input")
	failure(t, p.expect("POST", bookPath+"/purge", "editor", 422, `{"version":"0"}`), "invalid_input")
	failure(t, p.expect("POST", otherPath+"/books/"+book.ID.String()+"/purge", "owner", 404, `{"version":"2"}`), "unavailable")
	failure(t, p.expect("POST", bookPath+"/purge", "editor", 409, `{"version":"1"}`), "stale_version")

	// Unconfirmed purge returns exact impact counts: 3 readers (owner, reader1, former), 2 editions, 1 live PDF.
	confirmRec := p.expect("POST", bookPath+"/purge", "editor", 409, `{"version":"2"}`)
	confirm := readJSON[purgeConfirmResp](t, confirmRec)
	d := confirm.Error.Details
	if confirm.Error.Code != "confirmation_required" || d.AffectedReaders != 3 || d.AffectedCount != 3 || d.EditionsCount != 2 || d.PDFsCount != 1 || d.Digest == "" {
		t.Fatalf("unexpected impact payload: %+v", confirm)
	}

	// Tampered digest rejected.
	failure(t, p.expect("POST", bookPath+"/purge", "editor", 409, `{"version":"2","confirm_digest":"tampered"}`), "confirmation_required")

	// Digest is bound to actorId: owner cannot reuse editor's digest.
	ownerRetry := readJSON[purgeConfirmResp](t, p.expect("POST", bookPath+"/purge", "owner", 409,
		fmt.Sprintf(`{"version":"2","confirm_digest":%q}`, d.Digest)))
	if ownerRetry.Error.Details.Digest == d.Digest {
		t.Fatal("expected purge digest to be bound to actor ID")
	}

	// Impact change (editor starts tracking) invalidates previous digest.
	p.tracking(bookPath, "editor", book.Editions[0].ID, "0")
	updated := readJSON[purgeConfirmResp](t, p.expect("POST", bookPath+"/purge", "editor", 409,
		fmt.Sprintf(`{"version":"2","confirm_digest":%q}`, d.Digest)))
	if updated.Error.Details.AffectedReaders != 4 || updated.Error.Details.Digest == d.Digest {
		t.Fatalf("expected updated impact after new tracker: %+v", updated)
	}

	// Confirming with current digest deletes the book.
	res := readJSON[books.PurgeResult](t, p.expect("POST", bookPath+"/purge", "editor", 200,
		fmt.Sprintf(`{"version":"2","confirm_digest":%q}`, updated.Error.Details.Digest)))
	if res.AffectedReaders != 4 || res.EditionsCount != 2 || res.PDFsCount != 1 || res.Title != "Impact Book" || res.Author != "Ada" {
		t.Fatalf("unexpected purge summary: %+v", res)
	}

	// Zero-reader book still requires confirmation (affected_readers=0, editions_count=1, pdfs_count=0).
	zeroBook := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Unread", "Author", nil)))
	zeroConfirm := readJSON[purgeConfirmResp](t, p.expect("POST", path+"/books/"+zeroBook.ID.String()+"/purge", "editor", 409, `{"version":"1"}`))
	if zeroConfirm.Error.Details.AffectedReaders != 0 || zeroConfirm.Error.Details.AffectedCount != 0 || zeroConfirm.Error.Details.EditionsCount != 1 || zeroConfirm.Error.Details.PDFsCount != 0 || zeroConfirm.Error.Details.Digest == "" {
		t.Fatalf("unexpected zero-impact confirmation: %+v", zeroConfirm)
	}
}

// @tier durable
func TestGlobalBookPurgeCleanupAndAuditTrail(t *testing.T) {
	p := setupPhase4(t)
	ctx := t.Context()
	p.profiles("owner", "editor", "bob", "carol")
	space, path := p.createSpace("owner")
	for _, user := range []string{"editor", "bob", "carol"} {
		p.joinReader(path, "owner", user)
	}
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, true, true, false, false, true))

	exclusiveCover := seedCover(t, p, space.ID, "owner")
	sharedCover := seedCover(t, p, space.ID, "owner")

	target := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Solaris", "Stanislaw Lem", &exclusiveCover)))
	otherBook := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Fiasco", "Stanislaw Lem", &sharedCover)))
	trashedBook := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Secret Trash", "Hidden Author", &sharedCover)))

	ed2 := readJSON[books.Edition](t, p.expect("POST", path+"/books/"+target.ID.String()+"/editions", "owner", 201, baseEdition))
	targetEd1 := target.Editions[0].ID
	targetPath := path + "/books/" + target.ID.String()

	// Seed tracking + chapter check.
	ed1 := readJSON[books.Edition](t, p.expect("GET", targetPath+"/editions/"+targetEd1.String(), "owner", 200, ""))
	p.tracking(targetPath, "bob", targetEd1, "0")
	p.expect("PUT", targetPath+"/editions/"+targetEd1.String()+"/chapters/"+ed1.Chapters[0].ID.String()+"/check",
		"bob", 200, `{"checked":true,"version":"1","edition_version":"1"}`)

	// Seed one S3 PDF and one Google Drive PDF.
	s3Attempt := seedEditionPDF(t, p, space.ID, target.ID, targetEd1, "owner", false)
	driveFileID := "drv-file-solaris"
	driveAttempt := seedDriveEditionPDF(t, p, space.ID, target.ID, ed2.ID, "owner", "owner", driveFileID)

	// Seed completed study session pointing to target book.
	studyID := uuid.New()
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.study_sessions
		(id, user_id, space_id, book_id, label, status, accumulated_seconds)
		VALUES ($1, 'bob', $2, $3, 'Deep read', 'completed', 1800)`, studyID, space.ID, target.ID); err != nil {
		t.Fatal(err)
	}

	// Seed presence leases: owner carrying/reading target with handoffs to bob (target) & carol (otherBook); bob reading otherBook.
	ownerTab := path + "/presence/owner_tab_00000001"
	bobTab := path + "/presence/bob_tab_0000000001"
	carolTab := path + "/presence/carol_tab_00000001"
	p.expect("PUT", ownerTab, "owner", 200, fmt.Sprintf(`{"state":"browsing","seq":1,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":%q,"voice":"owner_voice_000001"}}`, target.ID))
	p.expect("PUT", bobTab, "bob", 200, fmt.Sprintf(`{"state":"reading","seq":1,"pose":{"x":5,"z":2,"yaw":0,"zone":"desks","book_id":%q,"voice":"bob_voice_00000001"}}`, otherBook.ID))
	p.expect("PUT", carolTab, "carol", 200, `{"state":"browsing","seq":1,"pose":{"x":6,"z":2,"yaw":0,"zone":"desks"}}`)
	p.expect("PUT", ownerTab, "owner", 200, fmt.Sprintf(`{"state":"browsing","seq":2,"pose":{"x":4,"z":2,"yaw":0,"zone":"desks","carrying":true,"book_id":%q,"voice":"owner_voice_000001"},"handoff":{"id":"handoff_target_00001","to":"bob","book_id":%q,"status":"offer"}}`, target.ID, target.ID))
	// Mark owner as reading target and add an unrelated handoff to carol directly in connections so both coexist.
	if _, err := p.database.Exec(ctx, `UPDATE shelf.presence_leases
		SET state='reading',
			connections = COALESCE(connections, '{}'::jsonb) || jsonb_build_object(
				'bob', jsonb_build_object('link', jsonb_build_object('from','owner_voice_000001','to','bob_voice_00000001','id','vl1','type','offer','sdp','v=0'), 'sent', now()),
				'handoff:carol', jsonb_build_object('id','handoff_other_000001','from','owner','to','carol','book_id',$2::text,'status','offer','sent_at',now(),'expires_at',now()+interval '30 seconds')
			)
		WHERE space_id=$1 AND user_id='owner' AND session_id='owner_tab_00000001'`, space.ID, otherBook.ID.String()); err != nil {
		t.Fatal(err)
	}

	// Soft-delete trashedBook so we can verify activity visibility for book_trashed vs book_purged.
	p.expect("POST", path+"/books/"+trashedBook.ID.String()+"/delete", "editor", 204, `{"version":"1"}`)

	// Verify rollback safety inside WithSpaceLock before running real purge.
	sentinel := errors.New("rollback-check")
	err := p.database.WithSpaceLock(ctx, space.ID, func(txCtx context.Context, tx pgx.Tx, _ int64) error {
		deleted, err := books.PurgeBooks(txCtx, tx, space.ID, []uuid.UUID{target.ID})
		if err != nil || deleted != 1 {
			t.Fatalf("in-tx PurgeBooks = %d, %v", deleted, err)
		}
		var state string
		if err := tx.QueryRow(txCtx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, s3Attempt).Scan(&state); err != nil || state != "cleanup_needed" {
			t.Fatalf("in-tx s3Attempt state = %q, %v", state, err)
		}
		var revoked bool
		if err := tx.QueryRow(txCtx, `SELECT revoke FROM shelf.drive_grants WHERE file_id=$1`, driveFileID).Scan(&revoked); err != nil || !revoked {
			t.Fatalf("in-tx drive grant revoke = %v, %v", revoked, err)
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("expected rollback sentinel, got %v", err)
	}
	var stillExists bool
	if err := p.database.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.books WHERE id=$1)`, target.ID).Scan(&stillExists); err != nil || !stillExists {
		t.Fatalf("book vanished despite rollback: exists=%v err=%v", stillExists, err)
	}
	var s3AfterRollback string
	if err := p.database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, s3Attempt).Scan(&s3AfterRollback); err != nil || s3AfterRollback != "committed" {
		t.Fatalf("s3 attempt escaped rollback: %q %v", s3AfterRollback, err)
	}
	var driveRevokeRollback bool
	if err := p.database.QueryRow(ctx, `SELECT revoke FROM shelf.drive_grants WHERE file_id=$1`, driveFileID).Scan(&driveRevokeRollback); err != nil || driveRevokeRollback {
		t.Fatalf("drive grant escaped rollback: %v %v", driveRevokeRollback, err)
	}
	var purgedEventsRollback int
	if err := p.database.QueryRow(ctx, `SELECT count(*) FROM shelf.activity_events WHERE space_id=$1 AND kind='book_purged'`, space.ID).Scan(&purgedEventsRollback); err != nil || purgedEventsRollback != 0 {
		t.Fatalf("book_purged event escaped rollback: %d %v", purgedEventsRollback, err)
	}

	// Now perform real confirmed global purge as editor (no can_delete_books flag).
	before := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	confirm := readJSON[purgeConfirmResp](t, p.expect("POST", targetPath+"/purge", "editor", 409, `{"version":"2"}`))
	race := raceRequests(
		func() *httptest.ResponseRecorder {
			return p.request("POST", targetPath+"/purge", "editor", fmt.Sprintf(`{"version":"2","confirm_digest":%q}`, confirm.Error.Details.Digest))
		},
		func() *httptest.ResponseRecorder {
			return p.request("POST", targetPath+"/purge", "editor", fmt.Sprintf(`{"version":"2","confirm_digest":%q}`, confirm.Error.Details.Digest))
		},
	)
	var win *httptest.ResponseRecorder
	switch {
	case race[0].Code == 200 && race[1].Code == 404:
		win = race[0]
	case race[1].Code == 200 && race[0].Code == 404:
		win = race[1]
	default:
		t.Fatalf("unexpected concurrent purge results: %d (%s) and %d (%s)", race[0].Code, race[0].Body, race[1].Code, race[1].Body)
	}
	summary := readJSON[books.PurgeResult](t, win)
	if summary.DeletedBookID != target.ID || summary.Title != "Solaris" || summary.Author != "Stanislaw Lem" ||
		summary.EditionsCount != 2 || summary.PDFsCount != 2 || summary.AffectedReaders != 1 || summary.WasTrashed {
		t.Fatalf("unexpected purge summary: %+v", summary)
	}

	// Space revision bumped.
	after := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	if after.Revision == before.Revision {
		t.Fatalf("purge did not bump space revision: %s", after.Revision)
	}

	// All dependent rows removed.
	for name, q := range map[string]string{
		"books":          `SELECT count(*) FROM shelf.books WHERE id=$1`,
		"editions":       `SELECT count(*) FROM shelf.editions WHERE book_id=$1`,
		"edition_pdfs":   `SELECT count(*) FROM shelf.edition_pdfs WHERE book_id=$1`,
		"tracking":       `SELECT count(*) FROM shelf.tracking WHERE book_id=$1`,
		"chapter_checks": `SELECT count(*) FROM shelf.chapter_checks WHERE book_id=$1`,
	} {
		var count int
		if err := p.database.QueryRow(ctx, q, target.ID).Scan(&count); err != nil || count != 0 {
			t.Fatalf("expected 0 %s rows after purge, got %d (%v)", name, count, err)
		}
	}

	// Both PDF cleanup attempts queued and Drive grant flagged for revocation.
	for _, attemptID := range []uuid.UUID{s3Attempt, driveAttempt} {
		var state string
		if err := p.database.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, attemptID).Scan(&state); err != nil || state != "cleanup_needed" {
			t.Fatalf("pdf attempt %s state = %q (%v), want cleanup_needed", attemptID, state, err)
		}
	}
	var driveRevoked bool
	if err := p.database.QueryRow(ctx, `SELECT revoke FROM shelf.drive_grants WHERE file_id=$1`, driveFileID).Scan(&driveRevoked); err != nil || !driveRevoked {
		t.Fatalf("drive grant not flagged for revocation: %v %v", driveRevoked, err)
	}

	// Exclusive cover retired; shared cover untouched.
	var exclRetiring, sharedRetiring bool
	if err := p.database.QueryRow(ctx, `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, exclusiveCover).Scan(&exclRetiring); err != nil || !exclRetiring {
		t.Fatalf("exclusive cover not retired: %v %v", exclRetiring, err)
	}
	if err := p.database.QueryRow(ctx, `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, sharedCover).Scan(&sharedRetiring); err != nil || sharedRetiring {
		t.Fatalf("shared cover unexpectedly retired: %v %v", sharedRetiring, err)
	}

	// study_sessions preserved with book_id = NULL.
	var sessionBookID *uuid.UUID
	if err := p.database.QueryRow(ctx, `SELECT book_id FROM shelf.study_sessions WHERE id=$1`, studyID).Scan(&sessionBookID); err != nil || sessionBookID != nil {
		t.Fatalf("study session lost or retained purged book_id: %v (%v)", sessionBookID, err)
	}

	// Owner's presence lease cleared target book & handoff:bob while preserving voice link and handoff:carol.
	var ownerState string
	var ownerPose, ownerConns map[string]any
	if err := p.database.QueryRow(ctx, `SELECT state, pose, connections FROM shelf.presence_leases
		WHERE space_id=$1 AND user_id='owner' AND session_id='owner_tab_00000001'`, space.ID).
		Scan(&ownerState, &ownerPose, &ownerConns); err != nil {
		t.Fatal(err)
	}
	if ownerState != "browsing" {
		t.Fatalf("owner state = %q, want browsing", ownerState)
	}
	if _, hasBook := ownerPose["book_id"]; hasBook {
		t.Fatalf("purged book_id lingered in owner pose: %+v", ownerPose)
	}
	if _, hasCarrying := ownerPose["carrying"]; hasCarrying {
		t.Fatalf("carrying flag lingered in owner pose: %+v", ownerPose)
	}
	if ownerPose["voice"] != "owner_voice_000001" {
		t.Fatalf("voice session lost from owner pose: %+v", ownerPose)
	}
	if _, hasTargetHandoff := ownerConns["handoff:bob"]; hasTargetHandoff {
		t.Fatalf("purged handoff:bob lingered in owner connections: %+v", ownerConns)
	}
	if _, hasOtherHandoff := ownerConns["handoff:carol"]; !hasOtherHandoff {
		t.Fatalf("unrelated handoff:carol was removed: %+v", ownerConns)
	}
	if _, hasVoiceLink := ownerConns["bob"]; !hasVoiceLink {
		t.Fatalf("unrelated voice link was removed: %+v", ownerConns)
	}

	// Bob's lease referencing otherBook is untouched.
	var bobState string
	var bobPose map[string]any
	if err := p.database.QueryRow(ctx, `SELECT state, pose FROM shelf.presence_leases
		WHERE space_id=$1 AND user_id='bob' AND session_id='bob_tab_0000000001'`, space.ID).
		Scan(&bobState, &bobPose); err != nil {
		t.Fatal(err)
	}
	if bobState != "reading" || bobPose["book_id"] != otherBook.ID.String() {
		t.Fatalf("unrelated bob presence lease mutated: state=%q pose=%+v", bobState, bobPose)
	}

	// Durable book_purged event persisted in activity_events with book_id = NULL and structured payload.
	var evtBookID *uuid.UUID
	var evtActor string
	var evtPayload []byte
	if err := p.database.QueryRow(ctx, `SELECT book_id, actor_id, payload FROM shelf.activity_events
		WHERE space_id=$1 AND kind='book_purged'`, space.ID).Scan(&evtBookID, &evtActor, &evtPayload); err != nil {
		t.Fatalf("missing book_purged activity event: %v", err)
	}
	if evtBookID != nil || evtActor != "editor" {
		t.Fatalf("unexpected book_purged metadata: book_id=%v actor=%q", evtBookID, evtActor)
	}
	var payload map[string]any
	if err := json.Unmarshal(evtPayload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload["deleted_book_id"] != target.ID.String() || payload["title"] != "Solaris" || payload["author"] != "Stanislaw Lem" ||
		payload["editions_count"] != float64(2) || payload["pdfs_count"] != float64(2) || payload["affected_readers"] != float64(1) {
		t.Fatalf("unexpected book_purged payload: %+v", payload)
	}

	// Activity feed visibility: editor sees both book_purged and book_trashed; reader sees book_purged but NOT book_trashed.
	editorFeed := readJSON[activity.Page](t, p.expect("GET", path+"/activity", "editor", 200, ""))
	var sawEditorPurged, sawEditorTrashed bool
	for _, item := range editorFeed.Items {
		if item.Kind == activity.KindBookPurged {
			sawEditorPurged = true
		}
		if item.Kind == activity.KindBookTrashed && item.BookID != nil && *item.BookID == trashedBook.ID {
			sawEditorTrashed = true
		}
	}
	if !sawEditorPurged || !sawEditorTrashed {
		t.Fatalf("editor activity feed missing expected events: purged=%v trashed=%v", sawEditorPurged, sawEditorTrashed)
	}

	readerFeed := readJSON[activity.Page](t, p.expect("GET", path+"/activity", "bob", 200, ""))
	var sawReaderPurged, sawReaderTrashed bool
	for _, item := range readerFeed.Items {
		if item.Kind == activity.KindBookPurged {
			sawReaderPurged = true
		}
		if item.Kind == activity.KindBookTrashed {
			sawReaderTrashed = true
		}
	}
	if !sawReaderPurged || sawReaderTrashed {
		t.Fatalf("unexpected reader activity feed visibility: purged=%v trashed=%v", sawReaderPurged, sawReaderTrashed)
	}
}

// @tier durable
func TestMigration0036BookPurgeActivityReversible(t *testing.T) {
	p := setupPhase4(t)
	ctx := t.Context()
	p.profiles("owner")
	space, path := p.createSpace("owner")
	book := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Constraint Check", "Author", nil)))

	// book_purged with non-null book_id must fail check constraint.
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.activity_events (space_id, actor_id, book_id, kind, payload)
		VALUES ($1, 'owner', $2, 'book_purged', '{}'::jsonb)`, space.ID, book.ID); err == nil {
		t.Fatal("expected book_purged with non-null book_id to fail constraint")
	}

	// Both book_trashed and book_purged (book_id NULL) succeed after up migration.
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.activity_events (space_id, actor_id, book_id, kind, payload)
		VALUES ($1, 'owner', $2, 'book_trashed', '{"title":"Constraint Check"}'::jsonb),
		       ($1, 'owner', NULL, 'book_purged', '{"title":"Constraint Check"}'::jsonb)`, space.ID, book.ID); err != nil {
		t.Fatalf("insert trashed/purged events failed: %v", err)
	}

	downSQL, err := migrations.Migrations.ReadFile("migrations/0036_book_purge_activity.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	upSQL, err := migrations.Migrations.ReadFile("migrations/0036_book_purge_activity.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(ctx, string(downSQL)); err != nil {
		t.Fatalf("0036 down failed: %v", err)
	}

	var remaining int
	if err := p.database.QueryRow(ctx, `SELECT count(*) FROM shelf.activity_events WHERE space_id=$1 AND kind IN ('book_trashed', 'book_purged')`, space.ID).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("0036 down left trashed/purged rows: %d (%v)", remaining, err)
	}
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.activity_events (space_id, actor_id, book_id, kind, payload)
		VALUES ($1, 'owner', NULL, 'book_purged', '{}'::jsonb)`, space.ID); err == nil {
		t.Fatal("expected book_purged to be rejected after 0036 down")
	}

	if _, err := p.database.Exec(ctx, string(upSQL)); err != nil {
		t.Fatalf("0036 re-up failed: %v", err)
	}
	if _, err := p.database.Exec(ctx, `INSERT INTO shelf.activity_events (space_id, actor_id, book_id, kind, payload)
		VALUES ($1, 'owner', NULL, 'book_purged', '{}'::jsonb)`, space.ID); err != nil {
		t.Fatalf("book_purged rejected after 0036 re-up: %v", err)
	}
}
