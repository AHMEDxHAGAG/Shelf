package app

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
)

func TestEditionEditValidationConflictsAndAuth(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	_, path := p.createSpace("owner")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, true))

	root := path + "/books"
	book := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		draft("Dune", "OL8W", "", "", `{"title":"Ch 1"},{"title":"Ch 2"}`)))
	bookPath := root + "/" + book.ID.String()
	ed1 := book.Editions[0]
	ed1Path := bookPath + "/editions/" + ed1.ID.String()

	ed2 := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "editor", 201,
		`{"label":"Hardcover","isbn13":"9780306406157","ol_edition_id":"OL101M","pages":500,"toc_source":"manual","chapters":[{"title":"One"}]}`))
	ed2Path := bookPath + "/editions/" + ed2.ID.String()

	// Auth checks
	req := httptest.NewRequest(http.MethodPatch, ed1Path, nil)
	req.Host = "shelf.example"
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, req)
	if rec.Code != 401 {
		t.Fatalf("unauthenticated PATCH edition = %d, want 401", rec.Code)
	}
	failure(t, p.expect("PATCH", ed1Path, "reader", 403, `{"version":"1","label":"Nope"}`), "forbidden")
	failure(t, p.expect("PATCH", ed1Path, "outsider", 404, `{"version":"1","label":"Nope"}`), "unavailable")

	// Validation checks
	for _, body := range []string{
		`{"version":"0","label":"Valid"}`,
		`{"version":"1"}`,
		`{"version":"1","label":""}`,
		`{"version":"1","isbn13":"9780306406158"}`,
		`{"version":"1","ol_edition_id":"BADID"}`,
		`{"version":"1","pages":0}`,
		`{"version":"1","pages":100001}`,
	} {
		failure(t, p.expect("PATCH", ed1Path, "editor", 422, body), "invalid_input")
	}

	// Duplicate identifier conflict
	failure(t, p.expect("PATCH", ed1Path, "editor", 409, `{"version":"1","isbn13":"0-306-40615-2"}`), "duplicate_book")
	failure(t, p.expect("PATCH", ed1Path, "editor", 409, `{"version":"1","ol_edition_id":"OL101M"}`), "duplicate_book")

	// Editor updates label, isbn13 (ISBN-10 canonicalized), ol_edition_id (path canonicalized), pages
	beforeSpace := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	updated := readJSON[books.Edition](t, p.expect("PATCH", ed1Path, "editor", 200,
		`{"version":"1","label":"Mass Market","isbn13":"0-451-52493-4","ol_edition_id":"/books/ol202m","pages":412}`))
	if updated.Version != "2" || updated.Label != "Mass Market" ||
		updated.ISBN == nil || *updated.ISBN != "9780451524935" ||
		updated.OLEditionID == nil || *updated.OLEditionID != "OL202M" ||
		updated.Pages == nil || *updated.Pages != 412 {
		t.Fatalf("unexpected updated edition: %+v", updated)
	}
	afterSpace := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	if afterSpace.Revision == beforeSpace.Revision {
		t.Fatalf("edition update did not bump space revision: %s", afterSpace.Revision)
	}

	// Stale version conflict
	stale := p.expect("PATCH", ed1Path, "editor", 409, `{"version":"1","label":"Stale"}`)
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

	// No-op PATCH returns current version without bumping
	noop := readJSON[books.Edition](t, p.expect("PATCH", ed1Path, "editor", 200, `{"version":"2","label":"Mass Market"}`))
	if noop.Version != "2" {
		t.Fatalf("no-op PATCH bumped version to %s", noop.Version)
	}

	// Lowering pages clears page bookmarks above new limit
	ed1Full := readJSON[books.Edition](t, p.expect("GET", ed1Path, "editor", 200, ""))
	p.tracking(bookPath, "editor", ed1.ID, "0")
	p.expect("PUT", ed1Path+"/progress/position", "editor", 200,
		fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":350,"version":"1","edition_version":"2"}`, ed1Full.Chapters[0].ID))
	shrunk := readJSON[books.Edition](t, p.expect("PATCH", ed1Path, "editor", 200, `{"version":"2","pages":300}`))
	if shrunk.Pages == nil || *shrunk.Pages != 300 || shrunk.Version != "3" {
		t.Fatalf("unexpected shrunk edition: %+v", shrunk)
	}
	prog := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "editor", 200, ""))
	if prog.Mine == nil || prog.Mine.CurrentPage != nil {
		t.Fatalf("lowering pages did not clear out-of-range page bookmark: %+v", prog.Mine)
	}

	// Clearing nullable fields back to null succeeds
	cleared := readJSON[books.Edition](t, p.expect("PATCH", ed2Path, "editor", 200,
		`{"version":"1","isbn13":null,"ol_edition_id":null,"pages":null}`))
	if cleared.ISBN != nil || cleared.OLEditionID != nil || cleared.Pages != nil || cleared.Version != "2" {
		t.Fatalf("clearing nullable fields failed: %+v", cleared)
	}
}

func TestEditionDeleteLastMigrationPDFAndAuth(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "departed", "outsider")
	space, path := p.createSpace("owner")
	_, otherPath := p.createSpace("owner")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.joinReader(path, "owner", "departed")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, true))

	root := path + "/books"
	book := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		draft("Earthsea", "", "", "", `{"title":"One"},{"title":"Two"}`)))
	otherBook := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		draft("Other Book", "", "", "", `{"title":"A"}`)))
	otherSpaceBook := readJSON[books.Book](t, p.expect("POST", otherPath+"/books", "owner", 201,
		draft("Other Space", "", "", "", `{"title":"B"}`)))

	bookPath := root + "/" + book.ID.String()
	ed1 := book.Editions[0]
	ed1Path := bookPath + "/editions/" + ed1.ID.String()

	// Auth checks
	req := httptest.NewRequest(http.MethodDelete, ed1Path+"?version=1", nil)
	req.Host = "shelf.example"
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, req)
	if rec.Code != 401 {
		t.Fatalf("unauthenticated DELETE edition = %d, want 401", rec.Code)
	}
	failure(t, p.expect("DELETE", ed1Path+"?version=1", "reader", 403, ""), "forbidden")
	failure(t, p.expect("DELETE", ed1Path+"?version=1", "outsider", 404, ""), "unavailable")

	// Malformed & validation checks
	failure(t, p.expect("DELETE", bookPath+"/editions/not-a-uuid?version=1", "editor", 400, ""), "malformed")
	for _, q := range []string{
		"",
		"?version=",
		"?version=0",
		"?version=01",
		"?version=-1",
		"?version=1&version=1",
		"?version=1&target_edition_id=not-a-uuid",
		"?version=1&target_edition_id=",
		"?version=1&target_edition_id=" + ed1.ID.String(),
		"?version=1&target_edition_id=" + uuid.NewString() + "&target_edition_id=" + uuid.NewString(),
	} {
		failure(t, p.expect("DELETE", ed1Path+q, "editor", 422, ""), "invalid_input")
	}

	// Missing / cross-book / cross-space editions
	failure(t, p.expect("DELETE", bookPath+"/editions/"+uuid.NewString()+"?version=1", "editor", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", bookPath+"/editions/"+otherBook.Editions[0].ID.String()+"?version=1", "editor", 404, ""), "unavailable")
	failure(t, p.expect("DELETE", path+"/books/"+otherSpaceBook.ID.String()+"/editions/"+otherSpaceBook.Editions[0].ID.String()+"?version=1", "owner", 404, ""), "unavailable")

	// Reject deleting the last remaining edition
	failure(t, p.expect("DELETE", ed1Path+"?version=1", "editor", 409, ""), "last_edition")

	// Add second and third editions
	ed2 := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "editor", 201,
		`{"label":"Illustrated","isbn13":null,"ol_edition_id":null,"pages":300,"toc_source":"manual","chapters":[{"title":"I"},{"title":"II"}]}`))
	ed2Path := bookPath + "/editions/" + ed2.ID.String()
	ed3 := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "editor", 201,
		`{"label":"Audiobook","isbn13":null,"ol_edition_id":null,"pages":null,"toc_source":"manual","chapters":[]}`))
	ed3Path := bookPath + "/editions/" + ed3.ID.String()

	// Deleting an untracked edition succeeds immediately without target_edition_id
	beforeNoTrack := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	p.expect("DELETE", ed3Path+"?version=1", "editor", 204, "")
	afterNoTrack := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	if afterNoTrack.Revision == beforeNoTrack.Revision {
		t.Fatalf("deleting edition did not bump space revision")
	}
	failure(t, p.expect("GET", ed3Path, "editor", 404, ""), "unavailable")

	// Target edition validation against other book / other space / unknown ID
	failure(t, p.expect("DELETE", ed1Path+"?version=1&target_edition_id="+otherBook.Editions[0].ID.String(), "editor", 422, ""), "invalid_input")
	failure(t, p.expect("DELETE", ed1Path+"?version=1&target_edition_id="+otherSpaceBook.Editions[0].ID.String(), "editor", 422, ""), "invalid_input")
	failure(t, p.expect("DELETE", ed1Path+"?version=1&target_edition_id="+uuid.NewString(), "editor", 422, ""), "invalid_input")

	// Track ed1 by active reader (with check + page bookmark) AND a member who later leaves.
	// Also record a check on ed2 for reader so we confirm ed2 checks survive migration.
	ed1Full := readJSON[books.Edition](t, p.expect("GET", ed1Path, "editor", 200, ""))
	p.tracking(bookPath, "reader", ed2.ID, "0")
	p.expect("PUT", ed2Path+"/chapters/"+ed2.Chapters[0].ID.String()+"/check", "reader", 200,
		`{"checked":true,"version":"1","edition_version":"1"}`)
	p.tracking(bookPath, "reader", ed1.ID, "2")
	p.expect("PUT", ed1Path+"/chapters/"+ed1Full.Chapters[0].ID.String()+"/check", "reader", 200,
		`{"checked":true,"version":"3","edition_version":"1"}`)
	p.expect("PUT", ed1Path+"/progress/position", "reader", 200,
		fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":42,"version":"4","edition_version":"1"}`, ed1Full.Chapters[1].ID))
	p.tracking(bookPath, "departed", ed1.ID, "0")
	p.expect("POST", path+"/leave", "departed", 204, "")

	// Stale version conflict
	p.expect("PATCH", ed1Path, "editor", 200, `{"version":"1","label":"Paperback Updated"}`)
	stale := p.expect("DELETE", ed1Path+"?version=1&target_edition_id="+ed2.ID.String(), "editor", 409, "")
	failure(t, stale, "stale_version")

	// Deleting ed1 without target_edition_id returns 409 confirmation_required with affected_count=2
	confirm := failure(t, p.expect("DELETE", ed1Path+"?version=2", "editor", 409, ""), "confirmation_required").Details
	if confirm.Count != 2 || confirm.Digest == "" {
		t.Fatalf("unexpected confirmation details: %+v", confirm)
	}

	// Seed live + retired PDFs on ed1 and a live PDF on ed2
	ed1RetiredPDF := seedEditionPDF(t, p, space.ID, book.ID, ed1.ID, "owner", true)
	ed1LivePDF := seedEditionPDF(t, p, space.ID, book.ID, ed1.ID, "owner", false)
	ed2LivePDF := seedEditionPDF(t, p, space.ID, book.ID, ed2.ID, "owner", false)

	// Delete ed1 migrating readers atomically to ed2
	p.expect("DELETE", ed1Path+"?version=2&target_edition_id="+ed2.ID.String(), "editor", 204, "")

	// Verify active reader migrated to ed2, page bookmark cleared, ed2 check preserved
	prog := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "reader", 200, ""))
	if prog.Mine == nil || prog.Mine.EditionID != ed2.ID || prog.Mine.CurrentPage != nil ||
		len(prog.Mine.Checked) != 1 || prog.Mine.Checked[0] != ed2.Chapters[0].ID {
		t.Fatalf("unexpected migrated reader progress: %+v", prog.Mine)
	}

	// Verify departed member tracking row also migrated to ed2 with cleared page bookmark
	var departedEd uuid.UUID
	var departedPage *int
	if err := p.database.QueryRow(t.Context(), `SELECT edition_id, current_page FROM shelf.tracking
		WHERE space_id=$1 AND book_id=$2 AND user_id='departed'`, space.ID, book.ID).Scan(&departedEd, &departedPage); err != nil {
		t.Fatal(err)
	}
	if departedEd != ed2.ID || departedPage != nil {
		t.Fatalf("departed member not migrated cleanly: edition=%s page=%v", departedEd, departedPage)
	}

	// Verify deleted edition rows, chapters, checks, and edition_pdfs are removed and cleanup queued
	var ed1Count, ed1Checks, ed1Chapters, ed1PDFs int
	if err := p.database.QueryRow(t.Context(), `SELECT
		(SELECT count(*) FROM shelf.editions WHERE id=$1),
		(SELECT count(*) FROM shelf.chapter_checks WHERE edition_id=$1),
		(SELECT count(*) FROM shelf.chapters WHERE edition_id=$1),
		(SELECT count(*) FROM shelf.edition_pdfs WHERE edition_id=$1)`, ed1.ID).
		Scan(&ed1Count, &ed1Checks, &ed1Chapters, &ed1PDFs); err != nil {
		t.Fatal(err)
	}
	if ed1Count != 0 || ed1Checks != 0 || ed1Chapters != 0 || ed1PDFs != 0 {
		t.Fatalf("leftover ed1 rows: ed=%d checks=%d ch=%d pdfs=%d", ed1Count, ed1Checks, ed1Chapters, ed1PDFs)
	}
	for _, attemptID := range []uuid.UUID{ed1RetiredPDF, ed1LivePDF} {
		var state string
		if err := p.database.QueryRow(t.Context(), `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, attemptID).Scan(&state); err != nil || state != "cleanup_needed" {
			t.Fatalf("deleted edition PDF attempt %s state = %q, err = %v; want cleanup_needed", attemptID, state, err)
		}
	}
	var ed2PDFState string
	if err := p.database.QueryRow(t.Context(), `SELECT state FROM shelf.pdf_upload_attempts WHERE id=$1`, ed2LivePDF).Scan(&ed2PDFState); err != nil || ed2PDFState != "committed" {
		t.Fatalf("surviving edition PDF attempt state = %q, err = %v; want committed", ed2PDFState, err)
	}

	// Book now has only ed2; deleting ed2 must be rejected with 409 last_edition
	failure(t, p.expect("DELETE", ed2Path+"?version=1", "editor", 409, ""), "last_edition")

	// Race: two concurrent deletes on a fresh 2-edition book
	raceBook := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		draft("Race Book", "", "", "", `{"title":"R1"}`)))
	raceBookPath := root + "/" + raceBook.ID.String()
	raceEd2 := readJSON[books.Edition](t, p.expect("POST", raceBookPath+"/editions", "editor", 201,
		`{"label":"Second","isbn13":null,"ol_edition_id":null,"pages":null,"toc_source":"manual","chapters":[]}`))
	results := raceRequests(
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", raceBookPath+"/editions/"+raceBook.Editions[0].ID.String()+"?version=1", "owner", "")
		},
		func() *httptest.ResponseRecorder {
			return p.request("DELETE", raceBookPath+"/editions/"+raceEd2.ID.String()+"?version=1", "editor", "")
		},
	)
	c0, c1 := results[0].Code, results[1].Code
	if !((c0 == 204 && c1 == 409) || (c0 == 409 && c1 == 204)) {
		t.Fatalf("concurrent delete race codes = (%d, %d), want one 204 and one 409", c0, c1)
	}
	var survivingCount int
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.editions WHERE space_id=$1 AND book_id=$2`,
		space.ID, raceBook.ID).Scan(&survivingCount); err != nil || survivingCount != 1 {
		t.Fatalf("expected exactly 1 surviving edition after race, got %d (err=%v)", survivingCount, err)
	}
}

func TestChapterPageRangesValidationAndLifecycle(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner")
	_, path := p.createSpace("owner")
	root := path + "/books"

	book := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		`{"title":"Range Book","author":"Author","description":null,"ol_work_id":null,"cover_id":null,"edition":{"label":"Paperback","isbn13":null,"ol_edition_id":null,"pages":200,"toc_source":"manual","chapters":[{"title":"Ch 1","start_page":1,"end_page":50},{"title":"Ch 2","start_page":51,"end_page":100}]}}`))
	bookPath := root + "/" + book.ID.String()
	edID := book.Editions[0].ID
	edPath := bookPath + "/editions/" + edID.String()

	ed := readJSON[books.Edition](t, p.expect("GET", edPath, "owner", 200, ""))
	if len(ed.Chapters) != 2 || ed.Chapters[0].StartPage == nil || *ed.Chapters[0].StartPage != 1 ||
		ed.Chapters[0].EndPage == nil || *ed.Chapters[0].EndPage != 50 {
		t.Fatalf("unexpected initial chapter ranges: %+v", ed.Chapters)
	}

	// Reject invalid ranges on PUT /chapters
	for _, bad := range []string{
		fmt.Sprintf(`{"version":"1","toc_source":"manual","chapters":[{"id":%q,"title":"Ch 1","start_page":0,"end_page":10}]}`, ed.Chapters[0].ID),
		fmt.Sprintf(`{"version":"1","toc_source":"manual","chapters":[{"id":%q,"title":"Ch 1","start_page":60,"end_page":50}]}`, ed.Chapters[0].ID),
		fmt.Sprintf(`{"version":"1","toc_source":"manual","chapters":[{"id":%q,"title":"Ch 1","start_page":1,"end_page":201}]}`, ed.Chapters[0].ID),
	} {
		failure(t, p.expect("PUT", edPath+"/chapters", "owner", 422, bad), "invalid_input")
	}

	// Omitting start_page/end_page preserves existing range; explicit null clears it.
	updated := readJSON[books.Edition](t, p.expect("PUT", edPath+"/chapters", "owner", 200,
		fmt.Sprintf(`{"version":"1","toc_source":"manual","chapters":[{"id":%q,"title":"Ch 1 Renamed"},{"id":%q,"title":"Ch 2","start_page":null,"end_page":null}]}`,
			ed.Chapters[0].ID, ed.Chapters[1].ID)))
	if updated.Chapters[0].StartPage == nil || *updated.Chapters[0].StartPage != 1 ||
		updated.Chapters[0].EndPage == nil || *updated.Chapters[0].EndPage != 50 {
		t.Fatalf("omitting page range did not preserve Ch 1 range: %+v", updated.Chapters[0])
	}
	if updated.Chapters[1].StartPage != nil || updated.Chapters[1].EndPage != nil {
		t.Fatalf("explicit null did not clear Ch 2 range: %+v", updated.Chapters[1])
	}

	// Adding chapters to a 0-chapter edition clears standalone page bookmark.
	zeroEd := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "owner", 201,
		`{"label":"Zero","isbn13":null,"ol_edition_id":null,"pages":150,"toc_source":"manual","chapters":[]}`))
	zeroPath := bookPath + "/editions/" + zeroEd.ID.String()
	p.expect("PUT", zeroPath+"/progress/position", "owner", 200,
		`{"mode":"page","chapter_id":null,"page":75,"version":"0","edition_version":"1"}`)
	p.expect("PUT", zeroPath+"/chapters", "owner", 200,
		`{"version":"1","toc_source":"manual","chapters":[{"title":"Added Ch 1","start_page":1,"end_page":150}]}`)
	prog := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "owner", 200, ""))
	if prog.Mine == nil || prog.Mine.CurrentPage != nil {
		t.Fatalf("adding chapters did not clear standalone page bookmark: %+v", prog.Mine)
	}
}

func TestEditionAndStudyReferences(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "other")
	space, path := p.createSpace("owner")
	_, other := p.createSpace("other")
	book := readJSON[books.Book](t, p.expect("POST", path+"/books", "owner", 201, draft("A", "OL8W", "", "", `{"title":"One"}`)))
	foreign := readJSON[books.Book](t, p.expect("POST", other+"/books", "other", 201, draft("B", "OL9W", "", "", `{"title":"Two"}`)))
	for _, id := range []uuid.UUID{foreign.ID, uuid.New()} {
		failure(t, p.expect("POST", "/api/v1/study/sessions", "owner", 404, fmt.Sprintf(`{"space_id":%q,"book_id":%q}`, space.ID, id)), "unavailable")
	}
	root := path + "/books/" + book.ID.String()
	ed := readJSON[books.Edition](t, p.expect("POST", root+"/editions", "owner", 201, `{"label":"Second","isbn13":null,"ol_edition_id":null,"pages":400,"toc_source":"manual","chapters":[{"title":"Start","start_page":1,"end_page":50},{"title":"Final","start_page":300,"end_page":400}]}`))
	ep := root + "/editions/" + ed.ID.String()
	p.expect("PATCH", ep, "owner", 200, `{"version":"1","pages":200}`)
	reduced := readJSON[books.Edition](t, p.expect("GET", ep, "owner", 200, ""))
	if reduced.Chapters[0].EndPage == nil || reduced.Chapters[1].StartPage != nil || reduced.Chapters[1].EndPage != nil {
		t.Fatal("only out-of-range chapter bounds should clear")
	}
	note := func(e, c uuid.UUID) string {
		return fmt.Sprintf(`{"kind":"note","body":"Keep me","edition_id":%q,"chapter_id":%q}`, e, c)
	}
	p.expect("POST", root+"/notes", "owner", 404, note(foreign.Editions[0].ID, ed.Chapters[0].ID))
	p.expect("POST", root+"/notes", "owner", 404, note(ed.ID, uuid.New()))
	p.expect("POST", root+"/notes", "owner", 201, note(ed.ID, ed.Chapters[0].ID))
	p.expect("DELETE", ep+"?version=2", "owner", 204, "")
	var count int
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.reading_notes WHERE book_id=$1 AND edition_id IS NULL AND chapter_id IS NULL`, book.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("detached notes=%d, err=%v", count, err)
	}
}
