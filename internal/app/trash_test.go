package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type trashPageResp struct {
	Items []struct {
		books.Card
		DeletedBy string    `json:"deleted_by"`
		DeletedAt time.Time `json:"deleted_at"`
	} `json:"items"`
	Next       *string `json:"next_cursor"`
	TotalCount int     `json:"total_count"`
	Revision   string  `json:"revision"`
}

func trashIntegrationSetup(t *testing.T) phase4 {
	t.Helper()
	p := setupPhase4(t)
	for _, version := range []string{"0002_cover_attempts", "0007_edition_pdfs"} {
		script, err := migrations.Migrations.ReadFile("migrations/" + version + ".up.sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := p.database.Exec(t.Context(), string(script)); err != nil {
			t.Fatalf("apply %s: %v", version, err)
		}
		down, err := migrations.Migrations.ReadFile("migrations/" + version + ".down.sql")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := p.database.Exec(context.Background(), string(down)); err != nil {
				t.Error(err)
			}
		})
	}
	return p
}

func seedCover(t *testing.T, p phase4, spaceID uuid.UUID, uploader string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	path := fmt.Sprintf("covers/%s/%s.jpg", spaceID, id)
	publicURL := "https://test.public.blob.vercel-storage.com/" + path
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.covers
		(id, space_id, uploader, blob_path, public_url, mime, bytes, created_at)
		VALUES ($1, $2, $3, $4, $5, 'image/jpeg', 120, now())`,
		id, spaceID, uploader, path, publicURL); err != nil {
		t.Fatal(err)
	}
	return id
}

func seedEditionPDF(t *testing.T, p phase4, spaceID, bookID, editionID uuid.UUID, uploader string, retired bool) uuid.UUID {
	t.Helper()
	attemptID := uuid.New()
	key := fmt.Sprintf("pdfs/%s/%s.pdf", spaceID, attemptID)
	sum := sha256.Sum256([]byte(attemptID.String()))
	sha := hex.EncodeToString(sum[:])
	attestedAt := time.Now().UTC().Truncate(time.Microsecond)
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.pdf_upload_attempts
		(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
		 original_filename, legal_attested_at, created_at, expires_at, state, finished_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 1024, 'book.pdf', $8::timestamptz, $8::timestamptz, $8::timestamptz+interval '10 minutes', 'committed', $8::timestamptz)`,
		attemptID, spaceID, bookID, editionID, uploader, key, sha, attestedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), `INSERT INTO shelf.edition_pdfs
		(space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
		 byte_size, page_count, original_filename, uploaded_by, legal_attested_at)
		VALUES ($1, $2, $3, $4, $5, 'etag-1', $6, 1024, 10, 'book.pdf', $7, $8)`,
		spaceID, bookID, editionID, attemptID, key, sha, uploader, attestedAt); err != nil {
		t.Fatal(err)
	}
	if retired {
		if _, err := p.database.Exec(t.Context(), `UPDATE shelf.edition_pdfs SET retiring_at=now() WHERE attempt_id=$1`, attemptID); err != nil {
			t.Fatal(err)
		}
	}
	return attemptID
}

func draftWithCover(title, author string, coverID *uuid.UUID) string {
	cover := "null"
	if coverID != nil {
		cover = fmt.Sprintf("%q", coverID.String())
	}
	return fmt.Sprintf(`{"title":%q,"author":%q,"description":null,"ol_work_id":null,"cover_id":%s,
		"edition":{"label":"Paperback","isbn13":null,"ol_edition_id":null,"pages":120,"toc_source":"manual",
		"chapters":[{"title":"One"},{"title":"Two"}]}}`, title, author, cover)
}

func TestTrashSearchPaginationCountAndRevision(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "deleter", "reader", "outsider")
	space, path := p.createSpace("owner")
	p.joinReader(path, "owner", "deleter")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/deleter", "owner", 200, memberPatch("1", false, false, false, true, false, false))

	empty := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	curSpace := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
	if len(empty.Items) != 0 || empty.Next != nil || empty.TotalCount != 0 || empty.Revision != curSpace.Revision {
		t.Fatalf("unexpected empty trash response: %+v (space rev %s)", empty, curSpace.Revision)
	}

	b1 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Dune", "Frank Herbert", nil)))
	b2 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Dune Messiah", "Frank Herbert", nil)))
	b3 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Foundation", "Isaac Asimov", nil)))
	bActive := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Dune Active", "Frank Herbert", nil)))
	_ = bActive
	bPunct := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("A—B", "Anon", nil)))

	for _, b := range []books.Book{b1, b2, b3, bPunct} {
		p.expect("POST", path+"/books/"+b.ID.String()+"/delete", "deleter", 204, `{"version":"1"}`)
	}

	// Authorization checks on GET /trash
	r := httptest.NewRequest(http.MethodGet, path+"/trash", nil)
	r.Host = "shelf.example"
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, r)
	if rec.Code != 401 {
		t.Fatalf("unauthenticated GET trash = %d, want 401", rec.Code)
	}
	failure(t, p.expect("GET", path+"/trash", "reader", 403, ""), "forbidden")
	failure(t, p.expect("GET", path+"/trash", "outsider", 404, ""), "unavailable")

	// Unfiltered pagination + revision consistency
	curSpace = readJSON[spaces.Space](t, p.expect("GET", path, "deleter", 200, ""))
	page1 := readJSON[trashPageResp](t, p.expect("GET", path+"/trash?limit=2", "deleter", 200, ""))
	if len(page1.Items) != 2 || page1.Next == nil || page1.TotalCount != 4 || page1.Revision != curSpace.Revision {
		t.Fatalf("unexpected trash page1: %+v (space rev %s)", page1, curSpace.Revision)
	}
	page2 := readJSON[trashPageResp](t, p.expect("GET", path+"/trash?limit=2&cursor="+url.QueryEscape(*page1.Next), "deleter", 200, ""))
	if len(page2.Items) != 2 || page2.Next != nil || page2.TotalCount != 4 || page2.Revision != curSpace.Revision {
		t.Fatalf("unexpected trash page2: %+v", page2)
	}

	// Filtered search preserves unfiltered total_count and binds cursors to q.
	filtered1 := readJSON[trashPageResp](t, p.expect("GET", path+"/trash?limit=1&q=DUNE", "owner", 200, ""))
	if len(filtered1.Items) != 1 || filtered1.Next == nil || filtered1.TotalCount != 4 || filtered1.Revision != curSpace.Revision {
		t.Fatalf("unexpected filtered page1: %+v", filtered1)
	}
	filteredCursor := url.QueryEscape(*filtered1.Next)
	filtered2 := readJSON[trashPageResp](t, p.expect("GET", path+"/trash?limit=1&q=dune&cursor="+filteredCursor, "owner", 200, ""))
	if len(filtered2.Items) != 1 || filtered2.Next != nil || filtered2.TotalCount != 4 {
		t.Fatalf("unexpected filtered page2: %+v", filtered2)
	}
	seen := map[uuid.UUID]bool{filtered1.Items[0].ID: true, filtered2.Items[0].ID: true}
	if !seen[b1.ID] || !seen[b2.ID] {
		t.Fatalf("filtered trash missed expected Dune books: %v", seen)
	}

	// Cursor mismatch & invalid q checks.
	failure(t, p.expect("GET", path+"/trash?q=foundation&cursor="+filteredCursor, "owner", 422, ""), "invalid_input")
	for _, badQuery := range []string{"q=", "q=%20%20", "q=a&q=b", "q=" + url.QueryEscape(string(make([]byte, 201)))} {
		failure(t, p.expect("GET", path+"/trash?"+badQuery, "owner", 422, ""), "invalid_input")
	}

	// Punctuation-only query matches only the punctuation book.
	punct := readJSON[trashPageResp](t, p.expect("GET", path+"/trash?q="+url.QueryEscape("—"), "owner", 200, ""))
	if len(punct.Items) != 1 || punct.Items[0].ID != bPunct.ID || punct.TotalCount != 4 {
		t.Fatalf("unexpected punctuation trash search: %+v", punct)
	}
	_ = space
}

func TestTrashPermanentDeleteValidationAuthAndRaces(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "deleter", "reader", "outsider")
	_, path := p.createSpace("owner")
	_, otherPath := p.createSpace("owner")
	p.joinReader(path, "owner", "deleter")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/deleter", "owner", 200, memberPatch("1", false, false, false, true, false, false))

	active := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Active Book", "Author", nil)))
	target := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("To Purge", "Author", nil)))
	otherBook := readJSON[books.Book](t, p.expect("POST", otherPath+"/books", "owner", 201, draftWithCover("Other Space", "Author", nil)))
	p.expect("POST", path+"/books/"+target.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	p.expect("POST", otherPath+"/books/"+otherBook.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)

	// Track chapter + page bookmark on a book we will permanently delete.
	tracked := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Tracked", "Author", nil)))
	ed := readJSON[books.Edition](t, p.expect("GET", path+"/books/"+tracked.ID.String()+"/editions/"+tracked.Editions[0].ID.String(), "owner", 200, ""))
	p.expect("PUT", path+"/books/"+tracked.ID.String()+"/progress/me", "owner", 200,
		fmt.Sprintf(`{"edition_id":%q,"version":"0"}`, ed.ID))
	p.expect("PUT", path+"/books/"+tracked.ID.String()+"/editions/"+ed.ID.String()+"/chapters/"+ed.Chapters[0].ID.String()+"/check",
		"owner", 200, `{"checked":true,"version":"1","edition_version":"1"}`)
	p.expect("PUT", path+"/books/"+tracked.ID.String()+"/editions/"+ed.ID.String()+"/progress/position",
		"owner", 200, fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":12,"version":"2","edition_version":"1"}`, ed.Chapters[1].ID))
	p.expect("POST", path+"/books/"+tracked.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)

	targetTrash := path + "/trash/" + target.ID.String()

	// Auth & validation checks
	failure(t, p.expect("DELETE", targetTrash, "reader", 403, ""), "forbidden")
	failure(t, p.expect("DELETE", targetTrash+"?version=2", "outsider", 404, ""), "unavailable")
	for _, bad := range []string{"", "?version=", "?version=0", "?version=01", "?version=-1", "?version=abc", "?version=2&version=2"} {
		failure(t, p.expect("DELETE", targetTrash+bad, "deleter", 422, ""), "invalid_input")
	}
	failure(t, p.expect("DELETE", path+"/trash/not-a-uuid?version=2", "owner", 400, ""), "malformed")
	// Active book and cross-space book are unavailable.
	failure(t, p.expect("DELETE", path+"/trash/"+active.ID.String()+"?version=1", "owner", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", path+"/trash/"+otherBook.ID.String()+"?version=2", "owner", 404, ""), "unavailable")
	// Stale version conflict returns current_version.
	stale := p.expect("DELETE", targetTrash+"?version=1", "owner", 409, "")
	if got := readJSON[struct {
		Error struct {
			Code    string `json:"code"`
			Details struct {
				Current string `json:"current_version"`
			} `json:"details"`
		} `json:"error"`
	}](t, stale); got.Error.Code != "stale_version" || got.Error.Details.Current != "2" {
		t.Fatalf("unexpected stale response: %s", stale.Body)
	}

	// Permanent deletion succeeds for tracked book with checks & page bookmark, bumps revision.
	before := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
	p.expect("DELETE", path+"/trash/"+tracked.ID.String()+"?version=2", "deleter", 204, "")
	after := readJSON[spaces.Space](t, p.expect("GET", path, "owner", 200, ""))
	if after.Revision == before.Revision {
		t.Fatalf("permanent delete did not bump space revision: %s", after.Revision)
	}
	failure(t, p.expect("DELETE", path+"/trash/"+tracked.ID.String()+"?version=2", "owner", 404, ""), "unavailable")

	// Race: permanent delete vs restore.
	raceResults := raceRequests(
		func() *httptest.ResponseRecorder { return p.request("DELETE", targetTrash+"?version=2", "owner", "") },
		func() *httptest.ResponseRecorder {
			return p.request("POST", path+"/books/"+target.ID.String()+"/restore", "deleter", `{"version":"2"}`)
		},
	)
	delCode, resCode := raceResults[0].Code, raceResults[1].Code
	switch {
	case delCode == 204 && resCode == 404:
		var exists bool
		if err := p.database.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM shelf.books WHERE id=$1)`, target.ID).Scan(&exists); err != nil || exists {
			t.Fatalf("deleted book still exists: exists=%v err=%v", exists, err)
		}
	case delCode == 404 && resCode == 200:
		var activeNow bool
		if err := p.database.QueryRow(t.Context(), `SELECT active FROM shelf.books WHERE id=$1`, target.ID).Scan(&activeNow); err != nil || !activeNow {
			t.Fatalf("restored book not active: active=%v err=%v", activeNow, err)
		}
	default:
		t.Fatalf("unexpected delete/restore race codes: delete=%d restore=%d", delCode, resCode)
	}

	// Race: concurrent double permanent delete.
	dbl := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Double", "Author", nil)))
	p.expect("POST", path+"/books/"+dbl.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	dblRes := raceRequests(
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", path+"/trash/"+dbl.ID.String()+"?version=2", "owner", "")
		},
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", path+"/trash/"+dbl.ID.String()+"?version=2", "deleter", "")
		},
	)
	if !((dblRes[0].Code == 204 && dblRes[1].Code == 404) || (dblRes[0].Code == 404 && dblRes[1].Code == 204)) {
		t.Fatalf("unexpected double-delete codes: %d %d", dblRes[0].Code, dblRes[1].Code)
	}
}

func TestTrashEmptyValidationSnapshotAndRaces(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "deleter", "reader", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "deleter")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/deleter", "owner", 200, memberPatch("1", false, false, false, true, false, false))

	// Auth & validation checks
	failure(t, p.expect("DELETE", path+"/trash", "reader", 403, ""), "forbidden")
	failure(t, p.expect("DELETE", path+"/trash?revision=1", "outsider", 404, ""), "unavailable")
	for _, bad := range []string{"", "?revision=", "?revision=0", "?revision=01", "?revision=-1", "?revision=abc", "?revision=1&revision=1"} {
		failure(t, p.expect("DELETE", path+"/trash"+bad, "owner", 422, ""), "invalid_input")
	}

	// Empty trash when already empty is an idempotent 204 with no revision bump.
	snap0 := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	p.expect("DELETE", path+"/trash?revision="+snap0.Revision, "owner", 204, "")
	snapAfterNoop := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	if snapAfterNoop.Revision != snap0.Revision {
		t.Fatalf("no-op empty trash bumped revision: %s -> %s", snap0.Revision, snapAfterNoop.Revision)
	}

	// Seed 2 trashed books and 1 active book.
	b1 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Alpha", "One", nil)))
	b2 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Beta", "Two", nil)))
	b3 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Gamma", "Three", nil)))
	active := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Stay Active", "Four", nil)))
	p.expect("POST", path+"/books/"+b1.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	p.expect("POST", path+"/books/"+b2.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)

	// Snapshot protection: trash b3 AFTER reviewing trash -> stale_version prevents deleting any entry.
	reviewed := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	p.expect("POST", path+"/books/"+b3.ID.String()+"/delete", "deleter", 204, `{"version":"1"}`)
	failure(t, p.expect("DELETE", path+"/trash?revision="+reviewed.Revision, "owner", 409, ""), "stale_version")
	afterStale := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	if afterStale.TotalCount != 3 {
		t.Fatalf("stale empty deleted items; total_count=%d, want 3", afterStale.TotalCount)
	}

	// Search query parameter on DELETE /trash does NOT limit deletion: entire trash is emptied.
	p.expect("DELETE", path+"/trash?revision="+afterStale.Revision+"&q=alpha", "deleter", 204, "")
	final := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	if final.TotalCount != 0 || len(final.Items) != 0 || final.Revision == afterStale.Revision {
		t.Fatalf("empty trash did not clear all entries and bump revision: %+v", final)
	}
	p.expect("GET", path+"/books/"+active.ID.String(), "owner", 200, "")

	// Race: empty trash vs restore.
	r1 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("RaceRestore", "A", nil)))
	p.expect("POST", path+"/books/"+r1.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	snapR := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	race1 := raceRequests(
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", path+"/trash?revision="+snapR.Revision, "owner", "")
		},
		func() *httptest.ResponseRecorder {
			return p.request("POST", path+"/books/"+r1.ID.String()+"/restore", "deleter", `{"version":"2"}`)
		},
	)
	if !((race1[0].Code == 204 && race1[1].Code == 404) || (race1[0].Code == 409 && race1[1].Code == 200)) {
		t.Fatalf("unexpected empty/restore race codes: empty=%d restore=%d", race1[0].Code, race1[1].Code)
	}

	// Race: empty trash vs soft-delete of another book.
	t1 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("OldTrash", "A", nil)))
	t2 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("NewTrash", "A", nil)))
	p.expect("POST", path+"/books/"+t1.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	snapT := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	race2 := raceRequests(
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", path+"/trash?revision="+snapT.Revision, "owner", "")
		},
		func() *httptest.ResponseRecorder {
			return p.request("POST", path+"/books/"+t2.ID.String()+"/delete", "deleter", `{"version":"1"}`)
		},
	)
	if race2[1].Code != 204 {
		t.Fatalf("soft-delete failed during race: %d %s", race2[1].Code, race2[1].Body)
	}
	var t2Exists, t2Active bool
	if err := p.database.QueryRow(t.Context(), `SELECT true, active FROM shelf.books WHERE id=$1`, t2.ID).Scan(&t2Exists, &t2Active); err != nil || !t2Exists || t2Active {
		t.Fatalf("newly trashed book was improperly deleted or still active: exists=%v active=%v err=%v", t2Exists, t2Active, err)
	}
	if race2[0].Code != 204 && race2[0].Code != 409 {
		t.Fatalf("unexpected empty trash race status: %d %s", race2[0].Code, race2[0].Body)
	}
}

func TestTrashPermanentDeleteCoversPDFsAndRollback(t *testing.T) {
	p := trashIntegrationSetup(t)
	p.profiles("owner")
	space, path := p.createSpace("owner")

	exclusiveCover := seedCover(t, p, space.ID, "owner")
	sharedCover := seedCover(t, p, space.ID, "owner")

	b1 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Book One", "Author", &exclusiveCover)))
	b2 := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Book Two", "Author", &sharedCover)))
	_ = readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draftWithCover("Active Shared", "Author", &sharedCover)))

	oldPDF := seedEditionPDF(t, p, space.ID, b1.ID, b1.Editions[0].ID, "owner", true)
	livePDF := seedEditionPDF(t, p, space.ID, b1.ID, b1.Editions[0].ID, "owner", false)

	p.expect("POST", path+"/books/"+b1.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)
	p.expect("POST", path+"/books/"+b2.ID.String()+"/delete", "owner", 204, `{"version":"1"}`)

	// Forced rollback restores book, edition, PDF attachment, attempt state, and cover retiring_at.
	sentinel := errors.New("force rollback")
	err := p.database.WithSpaceLock(t.Context(), space.ID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		deleted, err := books.PurgeTrashedBooks(ctx, tx, space.ID, []uuid.UUID{b1.ID})
		if err != nil || deleted != 1 {
			t.Fatalf("in-tx PurgeTrashedBooks = %d, %v", deleted, err)
		}
		var state string
		if err := tx.QueryRow(ctx, `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, livePDF).Scan(&state); err != nil || state != "cleanup_needed" {
			t.Fatalf("in-tx PDF attempt state = %q, %v; want cleanup_needed", state, err)
		}
		var retiring bool
		if err := tx.QueryRow(ctx, `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, exclusiveCover).Scan(&retiring); err != nil || !retiring {
			t.Fatalf("in-tx cover retiring = %v, %v; want true", retiring, err)
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("expected rollback sentinel, got %v", err)
	}
	var bookExists bool
	var pdfCount int
	var liveState string
	var coverRetiring bool
	if err := p.database.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM shelf.books WHERE id=$1)`, b1.ID).Scan(&bookExists); err != nil || !bookExists {
		t.Fatalf("book did not survive rollback: exists=%v err=%v", bookExists, err)
	}
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.edition_pdfs WHERE book_id=$1`, b1.ID).Scan(&pdfCount); err != nil || pdfCount != 2 {
		t.Fatalf("edition_pdfs count after rollback = %d, %v; want 2", pdfCount, err)
	}
	if err := p.database.QueryRow(t.Context(), `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, livePDF).Scan(&liveState); err != nil || liveState != "committed" {
		t.Fatalf("PDF attempt state after rollback = %q, %v; want committed", liveState, err)
	}
	if err := p.database.QueryRow(t.Context(), `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, exclusiveCover).Scan(&coverRetiring); err != nil || coverRetiring {
		t.Fatalf("cover retiring_at after rollback = %v, %v; want false", coverRetiring, err)
	}

	// Real DELETE /trash/{bookId} queues PDF cleanup and marks unreferenced cover retiring immediately.
	p.expect("DELETE", path+"/trash/"+b1.ID.String()+"?version=2", "owner", 204, "")
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.edition_pdfs WHERE book_id=$1`, b1.ID).Scan(&pdfCount); err != nil || pdfCount != 0 {
		t.Fatalf("edition_pdfs remained after delete: %d %v", pdfCount, err)
	}
	for _, attemptID := range []uuid.UUID{oldPDF, livePDF} {
		var state string
		if err := p.database.QueryRow(t.Context(), `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, attemptID).Scan(&state); err != nil || state != "cleanup_needed" {
			t.Fatalf("attempt %s state = %q, %v; want cleanup_needed", attemptID, state, err)
		}
	}
	if err := p.database.QueryRow(t.Context(), `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, exclusiveCover).Scan(&coverRetiring); err != nil || !coverRetiring {
		t.Fatalf("exclusive cover not marked retiring: %v %v", coverRetiring, err)
	}

	// Emptying b2 must NOT retire sharedCover because Active Shared still references it.
	snap := readJSON[trashPageResp](t, p.expect("GET", path+"/trash", "owner", 200, ""))
	p.expect("DELETE", path+"/trash?revision="+snap.Revision, "owner", 204, "")
	var sharedRetiring bool
	if err := p.database.QueryRow(t.Context(), `SELECT retiring_at IS NOT NULL FROM shelf.covers WHERE id=$1`, sharedCover).Scan(&sharedRetiring); err != nil || sharedRetiring {
		t.Fatalf("shared cover was retired while still referenced: %v %v", sharedRetiring, err)
	}
}
