package app

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
)

func TestGranularChaptersAuthScopingAndLifecycle(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "reader", "outsider")
	_, path := p.createSpace("owner")
	_, otherPath := p.createSpace("owner")
	p.joinReader(path, "owner", "editor")
	p.joinReader(path, "owner", "reader")
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, true))

	root := path + "/books"
	book := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		`{"title":"Dune","author":"Frank Herbert","description":null,"ol_work_id":null,"cover_id":null,"edition":{"label":"Hardcover","isbn13":null,"ol_edition_id":null,"pages":400,"toc_source":"ol","chapters":[{"title":"Ch 1","start_page":1,"end_page":50},{"title":"Ch 2","start_page":51,"end_page":100}]}}`))
	otherBook := readJSON[books.Book](t, p.expect("POST", root, "owner", 201,
		draft("Other Book", "", "", "", `{"title":"Other Ch"}`)))
	otherSpaceBook := readJSON[books.Book](t, p.expect("POST", otherPath+"/books", "owner", 201,
		draft("Other Space", "", "", "", `{"title":"Space Ch"}`)))

	bookPath := root + "/" + book.ID.String()
	edID := book.Editions[0].ID
	edPath := bookPath + "/editions/" + edID.String()
	chPath := edPath + "/chapters"
	initial := readJSON[books.Edition](t, p.expect("GET", edPath, "owner", 200, ""))
	c1, c2 := initial.Chapters[0], initial.Chapters[1]

	// Auth checks: unauthenticated 401, reader 403, outsider 404.
	for _, tc := range []struct{ method, target, body string }{
		{http.MethodPost, chPath, `{"version":"1","title":"X"}`},
		{http.MethodPatch, chPath + "/" + c1.ID.String(), `{"version":"1","title":"X"}`},
		{http.MethodDelete, chPath + "/" + c1.ID.String() + "?version=1", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.target, strings.NewReader(tc.body))
		req.Host = "shelf.example"
		if tc.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		p.handler.ServeHTTP(rec, req)
		if rec.Code != 401 {
			t.Fatalf("unauthenticated %s %s = %d, want 401", tc.method, tc.target, rec.Code)
		}
		failure(t, p.expect(tc.method, tc.target, "reader", 403, tc.body), "forbidden")
		failure(t, p.expect(tc.method, tc.target, "outsider", 404, tc.body), "unavailable")
	}

	// Malformed UUID & cross-book / cross-space / missing scoping.
	failure(t, p.expect("PATCH", chPath+"/not-a-uuid", "editor", 400, `{"version":"1","title":"Bad"}`), "malformed")
	failure(t, p.expect("DELETE", chPath+"/not-a-uuid?version=1", "editor", 400, ""), "malformed")
	otherEd := readJSON[books.Edition](t, p.expect("GET", root+"/"+otherBook.ID.String()+"/editions/"+otherBook.Editions[0].ID.String(), "owner", 200, ""))
	otherSpaceEd := readJSON[books.Edition](t, p.expect("GET", otherPath+"/books/"+otherSpaceBook.ID.String()+"/editions/"+otherSpaceBook.Editions[0].ID.String(), "owner", 200, ""))
	otherChID := otherEd.Chapters[0].ID
	otherSpaceChID := otherSpaceEd.Chapters[0].ID
	failure(t, p.expect("PATCH", chPath+"/"+uuid.NewString(), "editor", 404, `{"version":"1","title":"Missing"}`), "unavailable")
	failure(t, p.expect("PATCH", chPath+"/"+otherChID.String(), "editor", 404, `{"version":"1","title":"CrossBook"}`), "unavailable")
	failure(t, p.expect("PATCH", chPath+"/"+otherSpaceChID.String(), "editor", 404, `{"version":"1","title":"CrossSpace"}`), "unavailable")
	failure(t, p.expect("DELETE", chPath+"/"+otherChID.String()+"?version=1", "editor", 404, ""), "unavailable")

	// Validation on POST
	for _, body := range []string{
		`{"version":"0","title":"Ok"}`,
		`{"version":"1","title":"   "}`,
		`{"version":"1","title":"Ok","position":-1}`,
		`{"version":"1","title":"Ok","position":3}`,
		`{"version":"1","title":"Ok","start_page":0}`,
		`{"version":"1","title":"Ok","start_page":80,"end_page":50}`,
		`{"version":"1","title":"Ok","end_page":401}`,
	} {
		failure(t, p.expect("POST", chPath, "editor", 422, body), "invalid_input")
	}

	// POST append (omitted position), preserves toc_source="ol".
	ed := readJSON[books.Edition](t, p.expect("POST", chPath, "editor", 201,
		`{"version":"1","title":"  Ch 3  ","start_page":101,"end_page":150}`))
	if ed.Version != "2" || ed.Total != 3 || ed.TOCSource != "ol" ||
		ed.Chapters[2].Title != "Ch 3" || ed.Chapters[2].Position != 2 ||
		ed.Chapters[2].StartPage == nil || *ed.Chapters[2].StartPage != 101 ||
		ed.Chapters[2].EndPage == nil || *ed.Chapters[2].EndPage != 150 {
		t.Fatalf("unexpected edition after POST append: %+v", ed)
	}
	c3 := ed.Chapters[2]

	// Stale version on POST
	failure(t, p.expect("POST", chPath, "editor", 409, `{"version":"1","title":"Stale"}`), "stale_version")

	// POST insert at position 1 (shifts Ch 2 and Ch 3 down).
	ed = readJSON[books.Edition](t, p.expect("POST", chPath, "editor", 201,
		`{"version":"2","title":"Interlude","position":1,"start_page":50,"end_page":50}`))
	if ed.Version != "3" || ed.Total != 4 {
		t.Fatalf("unexpected edition after POST insert: %+v", ed)
	}
	interlude := ed.Chapters[1]
	wantOrder := []uuid.UUID{c1.ID, interlude.ID, c2.ID, c3.ID}
	for i, wantID := range wantOrder {
		if ed.Chapters[i].ID != wantID || ed.Chapters[i].Position != i {
			t.Fatalf("position %d got id=%s pos=%d, want id=%s pos=%d", i, ed.Chapters[i].ID, ed.Chapters[i].Position, wantID, i)
		}
	}

	// POST insert at position 0.
	ed = readJSON[books.Edition](t, p.expect("POST", chPath, "editor", 201,
		`{"version":"3","title":"Prologue","position":0}`))
	prologue := ed.Chapters[0]
	if ed.Version != "4" || ed.Total != 5 || ed.Chapters[1].ID != c1.ID || ed.Chapters[4].ID != c3.ID {
		t.Fatalf("unexpected edition after POST at 0: %+v", ed)
	}

	// PATCH validation checks
	for _, body := range []string{
		`{"version":"0","title":"Ok"}`,
		`{"version":"4"}`,
		`{"version":"4","title":""}`,
		`{"version":"4","title":null}`,
		`{"version":"4","position":-1}`,
		`{"version":"4","position":5}`,
		`{"version":"4","start_page":60}`, // c1 end_page is 50 -> start > end
		`{"version":"4","end_page":401}`,
	} {
		failure(t, p.expect("PATCH", chPath+"/"+c1.ID.String(), "editor", 422, body), "invalid_input")
	}

	// PATCH stale version
	failure(t, p.expect("PATCH", chPath+"/"+c1.ID.String(), "editor", 409, `{"version":"3","title":"Stale"}`), "stale_version")

	// PATCH no-op does not bump edition version or space revision.
	beforeSpace := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	noop := readJSON[books.Edition](t, p.expect("PATCH", chPath+"/"+c1.ID.String(), "editor", 200,
		`{"version":"4","title":"Ch 1","position":1,"start_page":1,"end_page":50}`))
	afterSpace := readJSON[spaces.Space](t, p.expect("GET", path, "editor", 200, ""))
	if noop.Version != "4" || afterSpace.Revision != beforeSpace.Revision {
		t.Fatalf("no-op PATCH bumped version (%s) or space revision (%s -> %s)", noop.Version, beforeSpace.Revision, afterSpace.Revision)
	}

	// PATCH rename & update start_page/end_page without sending position or touching siblings.
	ed = readJSON[books.Edition](t, p.expect("PATCH", chPath+"/"+c1.ID.String(), "editor", 200,
		`{"version":"4","title":"Chapter One Revised","start_page":5}`))
	if ed.Version != "5" || ed.Chapters[1].Title != "Chapter One Revised" ||
		ed.Chapters[1].StartPage == nil || *ed.Chapters[1].StartPage != 5 ||
		ed.Chapters[1].EndPage == nil || *ed.Chapters[1].EndPage != 50 {
		t.Fatalf("PATCH did not preserve omitted end_page or rename: %+v", ed.Chapters[1])
	}

	// PATCH explicit null clears page range.
	ed = readJSON[books.Edition](t, p.expect("PATCH", chPath+"/"+interlude.ID.String(), "editor", 200,
		`{"version":"5","start_page":null,"end_page":null}`))
	if ed.Version != "6" || ed.Chapters[2].StartPage != nil || ed.Chapters[2].EndPage != nil {
		t.Fatalf("PATCH explicit null did not clear page range: %+v", ed.Chapters[2])
	}

	// PATCH move upward (position 4 -> 0) and verify exact contiguous order.
	// Before: [prologue, c1, interlude, c2, c3]
	ed = readJSON[books.Edition](t, p.expect("PATCH", chPath+"/"+c3.ID.String(), "editor", 200,
		`{"version":"6","position":0}`))
	// After: [c3, prologue, c1, interlude, c2]
	wantUp := []uuid.UUID{c3.ID, prologue.ID, c1.ID, interlude.ID, c2.ID}
	for i, wantID := range wantUp {
		if ed.Chapters[i].ID != wantID || ed.Chapters[i].Position != i {
			t.Fatalf("after upward move pos %d got id=%s pos=%d, want id=%s", i, ed.Chapters[i].ID, ed.Chapters[i].Position, wantID)
		}
	}

	// PATCH move downward (position 0 -> 3).
	// After: [prologue, c1, interlude, c3, c2]
	ed = readJSON[books.Edition](t, p.expect("PATCH", chPath+"/"+c3.ID.String(), "editor", 200,
		`{"version":"7","position":3}`))
	wantDown := []uuid.UUID{prologue.ID, c1.ID, interlude.ID, c3.ID, c2.ID}
	for i, wantID := range wantDown {
		if ed.Chapters[i].ID != wantID || ed.Chapters[i].Position != i {
			t.Fatalf("after downward move pos %d got id=%s pos=%d, want id=%s", i, ed.Chapters[i].ID, ed.Chapters[i].Position, wantID)
		}
	}

	// Track reader: check c1 and set page bookmark on prologue (current unchecked chapter).
	p.tracking(bookPath, "reader", edID, "0")
	p.expect("PUT", chPath+"/"+c1.ID.String()+"/check", "reader", 200,
		`{"checked":true,"version":"1","edition_version":"8"}`)
	p.expect("PUT", edPath+"/progress/position", "reader", 200,
		fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":25,"version":"2","edition_version":"8"}`, prologue.ID))

	// DELETE validation & stale version.
	for _, q := range []string{
		"",
		"?version=0",
		"?version=8&version=8",
		"?version=8&confirm_removal=",
		"?version=8&confirm_removal=a&confirm_removal=b",
	} {
		failure(t, p.expect("DELETE", chPath+"/"+interlude.ID.String()+q, "editor", 422, ""), "invalid_input")
	}
	failure(t, p.expect("DELETE", chPath+"/"+interlude.ID.String()+"?version=7", "editor", 409, ""), "stale_version")

	// DELETE unchecked middle chapter compacts remaining positions without confirmation.
	ed = readJSON[books.Edition](t, p.expect("DELETE", chPath+"/"+interlude.ID.String()+"?version=8", "editor", 200, ""))
	wantAfterDel := []uuid.UUID{prologue.ID, c1.ID, c3.ID, c2.ID}
	if ed.Version != "9" || ed.Total != 4 {
		t.Fatalf("unexpected edition after unchecked DELETE: %+v", ed)
	}
	for i, wantID := range wantAfterDel {
		if ed.Chapters[i].ID != wantID || ed.Chapters[i].Position != i {
			t.Fatalf("after DELETE pos %d got id=%s pos=%d, want id=%s", i, ed.Chapters[i].ID, ed.Chapters[i].Position, wantID)
		}
	}
	// Retired chapter returns 404 on PATCH / DELETE.
	failure(t, p.expect("PATCH", chPath+"/"+interlude.ID.String(), "editor", 404, `{"version":"9","title":"Zombie"}`), "unavailable")
	failure(t, p.expect("DELETE", chPath+"/"+interlude.ID.String()+"?version=9", "editor", 404, ""), "unavailable")

	// DELETE checked chapter requires confirmation digest.
	confirm := failure(t, p.expect("DELETE", chPath+"/"+c1.ID.String()+"?version=9", "editor", 409, ""), "confirmation_required").Details
	if confirm.Count != 1 || confirm.Digest == "" {
		t.Fatalf("unexpected confirmation details: %+v", confirm)
	}
	// Wrong digest still rejected.
	failure(t, p.expect("DELETE", chPath+"/"+c1.ID.String()+"?version=9&confirm_removal=wrong", "editor", 409, ""), "confirmation_required")
	// Matching digest retires c1, compacts positions.
	ed = readJSON[books.Edition](t, p.expect("DELETE",
		chPath+"/"+c1.ID.String()+"?version=9&confirm_removal="+url.QueryEscape(confirm.Digest), "editor", 200, ""))
	if ed.Version != "10" || ed.Total != 3 {
		t.Fatalf("unexpected edition after confirmed DELETE: %+v", ed)
	}
	wantFinal := []uuid.UUID{prologue.ID, c3.ID, c2.ID}
	for i, wantID := range wantFinal {
		if ed.Chapters[i].ID != wantID || ed.Chapters[i].Position != i {
			t.Fatalf("after confirmed DELETE pos %d got id=%s pos=%d, want id=%s", i, ed.Chapters[i].ID, ed.Chapters[i].Position, wantID)
		}
	}
	// Existing check row remains in DB (soft-retire semantics matching PUT /chapters).
	var checkCount int
	if err := p.database.QueryRow(t.Context(), `SELECT count(*) FROM shelf.chapter_checks WHERE edition_id=$1 AND chapter_id=$2`,
		edID, c1.ID).Scan(&checkCount); err != nil || checkCount != 1 {
		t.Fatalf("expected retired chapter check preserved in DB, got %d (err=%v)", checkCount, err)
	}

	// DELETE bookmarked chapter (prologue) clears reader's page bookmark.
	ed = readJSON[books.Edition](t, p.expect("DELETE", chPath+"/"+prologue.ID.String()+"?version=10", "editor", 200, ""))
	if ed.Version != "11" || ed.Total != 2 {
		t.Fatalf("unexpected edition after bookmarked DELETE: %+v", ed)
	}
	prog := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "reader", 200, ""))
	if prog.Mine == nil || prog.Mine.CurrentPage != nil {
		t.Fatalf("retiring bookmarked chapter did not clear page bookmark: %+v", prog.Mine)
	}

	// Non-contiguous gap fallback test: introduce a gap directly in DB and verify POST compacts cleanly.
	if _, err := p.database.Exec(t.Context(), `UPDATE shelf.chapters SET position=position+10 WHERE edition_id=$1 AND retired_at IS NULL`, edID); err != nil {
		t.Fatal(err)
	}
	ed = readJSON[books.Edition](t, p.expect("POST", chPath, "editor", 201,
		`{"version":"11","title":"Epilogue","position":1}`))
	for i, ch := range ed.Chapters {
		if ch.Position != i {
			t.Fatalf("gap fallback POST left non-contiguous position %d at index %d", ch.Position, i)
		}
	}

	// Zero-chapter edition: adding first chapter via POST clears standalone page bookmark.
	zeroEd := readJSON[books.Edition](t, p.expect("POST", bookPath+"/editions", "owner", 201,
		`{"label":"Zero","isbn13":null,"ol_edition_id":null,"pages":150,"toc_source":"manual","chapters":[]}`))
	zeroPath := bookPath + "/editions/" + zeroEd.ID.String()
	p.expect("PUT", zeroPath+"/progress/position", "owner", 200,
		`{"mode":"page","chapter_id":null,"page":42,"version":"0","edition_version":"1"}`)
	p.expect("POST", zeroPath+"/chapters", "owner", 201,
		`{"version":"1","title":"First","start_page":1,"end_page":150}`)
	ownerProg := readJSON[progress.Progress](t, p.expect("GET", bookPath+"/progress", "owner", 200, ""))
	if ownerProg.Mine == nil || ownerProg.Mine.CurrentPage != nil {
		t.Fatalf("POST first chapter did not clear standalone page bookmark: %+v", ownerProg.Mine)
	}

	// Max 1000 chapters enforcement on POST.
	thousand := make([]string, 1000)
	for i := range thousand {
		thousand[i] = fmt.Sprintf(`{"title":"C%d"}`, i+1)
	}
	p.expect("PUT", zeroPath+"/chapters", "owner", 200,
		fmt.Sprintf(`{"version":"2","toc_source":"manual","chapters":[%s]}`, strings.Join(thousand, ",")))
	failure(t, p.expect("POST", zeroPath+"/chapters", "owner", 422, `{"version":"3","title":"Overflow"}`), "invalid_input")
}
