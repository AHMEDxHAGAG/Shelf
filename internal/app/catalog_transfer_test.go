package app

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
)

func TestCatalogImportAndExportEndpoints(t *testing.T) {
	p := setupPhase4(t)
	p.profiles("owner", "editor", "adder", "reader", "outsider")
	_, path := p.createSpace("owner")
	for _, user := range []string{"editor", "adder", "reader"} {
		p.joinReader(path, "owner", user)
	}
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))
	p.expect("PATCH", path+"/members/adder", "owner", 200, memberPatch("1", false, true, false, false, false, true))

	// Seed an existing book to test duplicate detection on import.
	existingResp := p.expect("POST", path+"/books", "owner", 201, `{
		"title": "Dune",
		"author": "Frank Herbert",
		"description": null,
		"ol_work_id": null,
		"cover_id": null,
		"edition": {
			"label": "Hardcover",
			"isbn13": "9780441172719",
			"ol_edition_id": null,
			"pages": 688,
			"toc_source": "manual",
			"chapters": [{"title": "Book One"}, {"title": "Book Two"}]
		}
	}`)
	var existing books.Book
	if err := json.Unmarshal(existingResp.Body.Bytes(), &existing); err != nil {
		t.Fatal(err)
	}

	// Enforce permissions on import (A) and export (E | O).
	failure(t, p.expect("POST", path+"/books/import", "reader", 403, `{"books":[{"title":"X","author":"Y"}]}`), "forbidden")
	failure(t, p.expect("POST", path+"/books/import", "editor", 403, `{"books":[{"title":"X","author":"Y"}]}`), "forbidden")
	failure(t, p.expect("POST", path+"/books/import", "outsider", 404, `{"books":[{"title":"X","author":"Y"}]}`), "unavailable")
	failure(t, p.expect("GET", path+"/export", "adder", 403, ""), "forbidden")
	failure(t, p.expect("GET", path+"/export", "reader", 403, ""), "forbidden")
	failure(t, p.expect("GET", path+"/export", "outsider", 404, ""), "unavailable")
	failure(t, p.expect("GET", path+"/export?format=xml", "owner", 422, ""), "invalid_input")

	// Enforce batch size cap (> 100 rows and 0 rows rejected).
	failure(t, p.expect("POST", path+"/books/import", "owner", 422, `{"books":[]}`), "invalid_input")
	tooMany := make([]string, books.MaxImportBatchSize+1)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf(`{"title":"Book %d","author":"Author %d"}`, i, i)
	}
	failure(t, p.expect("POST", path+"/books/import", "owner", 422, `{"books":[`+strings.Join(tooMany, ",")+`]}`), "invalid_input")

	// Dry-run preview returns would_add, skipped_duplicate (DB + intra-batch), and failed without mutating.
	importPayload := `{
		"dry_run": true,
		"books": [
			{"title":"=Formula Book","author":"Ada Lovelace","isbn13":"0441013597","pages":320,"status":"finished"},
			{"title":"Dune Reprint","author":"Frank Herbert","isbn13":"9780441172719"},
			{"title":"=Formula Book","author":"Ada Lovelace"},
			{"title":"","author":"No Title"}
		]
	}`
	previewResp := p.expect("POST", path+"/books/import", "adder", 200, importPayload)
	var preview books.ImportBooksResponse
	if err := json.Unmarshal(previewResp.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if !preview.DryRun || preview.Total != 4 || preview.Added != 1 || preview.Skipped != 2 || preview.Failed != 1 {
		t.Fatalf("unexpected dry-run summary: %+v", preview)
	}
	if preview.Results[0].Outcome != "would_add" {
		t.Errorf("row 0 outcome = %q, want would_add", preview.Results[0].Outcome)
	}
	if preview.Results[1].Outcome != "skipped_duplicate" || preview.Results[1].MatchedBy != "isbn13" || preview.Results[1].ExistingBookID == nil || *preview.Results[1].ExistingBookID != existing.ID {
		t.Errorf("row 1 unexpected duplicate result: %+v", preview.Results[1])
	}
	if preview.Results[2].Outcome != "skipped_duplicate" || preview.Results[2].ExistingRow == nil || *preview.Results[2].ExistingRow != 0 {
		t.Errorf("row 2 unexpected intra-batch duplicate result: %+v", preview.Results[2])
	}
	if preview.Results[3].Outcome != "failed" || preview.Results[3].Code != "invalid_input" {
		t.Errorf("row 3 unexpected failed result: %+v", preview.Results[3])
	}

	// Verify dry-run did not create any books.
	beforeCommit := p.expect("GET", path+"/export?format=json", "owner", 200, "")
	var exportBefore books.CatalogExport
	if err := json.Unmarshal(beforeCommit.Body.Bytes(), &exportBefore); err != nil {
		t.Fatal(err)
	}
	if len(exportBefore.Books) != 1 {
		t.Fatalf("dry-run mutated shelf: got %d books, want 1", len(exportBefore.Books))
	}

	// Commit import as adder (who also has can_track_progress).
	commitPayload := strings.Replace(importPayload, `"dry_run": true`, `"dry_run": false`, 1)
	commitResp := p.expect("POST", path+"/books/import", "adder", 200, commitPayload)
	var committed books.ImportBooksResponse
	if err := json.Unmarshal(commitResp.Body.Bytes(), &committed); err != nil {
		t.Fatal(err)
	}
	if committed.DryRun || committed.Added != 1 || committed.Skipped != 2 || committed.Failed != 1 {
		t.Fatalf("unexpected commit summary: %+v", committed)
	}
	if committed.Results[0].Outcome != "added" || committed.Results[0].BookID == nil {
		t.Fatalf("row 0 unexpected result: %+v", committed.Results[0])
	}
	if committed.Results[0].StatusApplied == nil || !*committed.Results[0].StatusApplied {
		t.Errorf("expected status_applied=true on row 0, got %+v", committed.Results[0])
	}
	if committed.Revision == exportBefore.Revision {
		t.Errorf("expected revision bump after commit, stayed %q", committed.Revision)
	}

	// Export JSON as editor (verifies E | O access).
	jsonExportResp := p.expect("GET", path+"/export?format=json", "editor", 200, "")
	if disp := jsonExportResp.Header().Get("Content-Disposition"); !strings.Contains(disp, ".json") {
		t.Errorf("missing JSON Content-Disposition: %q", disp)
	}
	var exported books.CatalogExport
	if err := json.Unmarshal(jsonExportResp.Body.Bytes(), &exported); err != nil {
		t.Fatal(err)
	}
	if len(exported.Books) != 2 {
		t.Fatalf("exported %d books, want 2", len(exported.Books))
	}
	if exported.Books[0].Editions[0].ChapterCount != 2 {
		t.Errorf("expected 2 chapters on Dune, got %d", exported.Books[0].Editions[0].ChapterCount)
	}
	if len(exported.Books[1].Readers) != 1 || exported.Books[1].Readers[0].Status != "finished" {
		t.Errorf("expected imported finished reader status on book 2, got %+v", exported.Books[1].Readers)
	}

	// Export CSV as owner and confirm RFC-4180 parsing + formula neutralization.
	csvExportResp := p.expect("GET", path+"/export?format=csv", "owner", 200, "")
	if ct := csvExportResp.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/csv") {
		t.Errorf("Content-Type = %q, want text/csv", ct)
	}
	records, err := csv.NewReader(strings.NewReader(csvExportResp.Body.String())).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 3 {
		t.Fatalf("CSV rows = %d, want 3 (header + 2 books)", len(records))
	}
	if records[2][1] != "'=Formula Book" {
		t.Errorf("CSV formula title = %q, want '=Formula Book", records[2][1])
	}
	if records[1][11] != "2" {
		t.Errorf("CSV chapter_count for Dune = %q, want 2", records[1][11])
	}
	if !strings.Contains(records[2][12], "finished") {
		t.Errorf("CSV member_progress = %q, want finished status", records[2][12])
	}
}
