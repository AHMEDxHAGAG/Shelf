package books

import (
	"encoding/csv"
	"strings"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
)

func TestSafeCSVCellNeutralizesFormulaInjection(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"Dune", "Dune"},
		{"=1+1", "'=1+1"},
		{"+cmd|' /C calc'!A0", "'+cmd|' /C calc'!A0"},
		{"-2+3", "'-2+3"},
		{"@SUM(1+1)", "'@SUM(1+1)"},
		{"\t=1+1", "'\t=1+1"},
		{"\r=1+1", "'\r=1+1"},
		{"  =HYPERLINK(\"http://evil\")", "'  =HYPERLINK(\"http://evil\")"},
		{"Normal - Subtitle", "Normal - Subtitle"},
	}
	for _, tc := range cases {
		if got := safeCSVCell(tc.in); got != tc.want {
			t.Errorf("safeCSVCell(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestExportFilenameSanitization(t *testing.T) {
	cases := []struct {
		name string
		ext  string
		want string
	}{
		{"Book Club!", "csv", "book-club-catalog.csv"},
		{"../evil/path\"name", "json", "evilpathname-catalog.json"},
		{"!!!", "csv", "shelf-catalog.csv"},
		{"My   Sci-Fi_Shelf", "json", "my-sci-fi-shelf-catalog.json"},
	}
	for _, tc := range cases {
		if got := exportFilename(tc.name, tc.ext); got != tc.want {
			t.Errorf("exportFilename(%q, %q) = %q, want %q", tc.name, tc.ext, got, tc.want)
		}
	}
}

func TestEncodeCatalogCSVEscapesAndIncludesAllFields(t *testing.T) {
	isbn := "9780441172719"
	pages := 688
	pct := 50
	desc := "He who controls \"the spice\", controls\nthe universe."
	bookID := uuid.New()
	edID := uuid.New()
	export := CatalogExport{
		SpaceID:    uuid.New(),
		SpaceName:  "Sci-Fi",
		Revision:   "4",
		ExportedAt: time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC),
		Books: []ExportBook{
			{
				ID:          bookID,
				Title:       "=EVIL() Dune",
				Author:      "Frank Herbert",
				Description: &desc,
				Version:     "1",
				CreatedAt:   time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC),
				Editions: []ExportEdition{
					{
						ID:           edID,
						Label:        "Paperback",
						ISBN13:       &isbn,
						Pages:        &pages,
						TOCSource:    "manual",
						ChapterCount: 12,
					},
				},
				Readers: []ExportReader{
					{
						UserID:      "u1",
						DisplayName: "+Alice",
						EditionID:   edID,
						Status:      progress.StatusReading,
						Done:        6,
						Total:       12,
						Percent:     &pct,
					},
				},
			},
		},
	}

	raw, err := encodeCatalogCSV(export)
	if err != nil {
		t.Fatal(err)
	}
	records, err := csv.NewReader(strings.NewReader(string(raw))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 2 {
		t.Fatalf("got %d CSV rows, want 2", len(records))
	}
	row := records[1]
	if row[1] != "'=EVIL() Dune" {
		t.Errorf("title = %q, want formula-neutralized value", row[1])
	}
	if row[3] != desc {
		t.Errorf("description round-trip = %q, want %q", row[3], desc)
	}
	if row[7] != isbn || row[9] != "688" || row[11] != "12" {
		t.Errorf("unexpected edition fields: isbn=%q pages=%q chapters=%q", row[7], row[9], row[11])
	}
	if !strings.HasPrefix(row[12], "'+Alice: reading (6/12 chapters, 50%)") {
		t.Errorf("member_progress = %q, want neutralized summary", row[12])
	}
}

func TestValidateImportRow(t *testing.T) {
	badPages := 0
	badISBN := "123"
	badStatus := "reading-ish"
	_, fields, _ := validateImportRow(ImportBookInput{
		Title:  "  ",
		Author: "Author",
		ISBN13: &badISBN,
		Pages:  &badPages,
		Status: &badStatus,
	})
	want := map[string]bool{"title": true, "isbn13": true, "pages": true, "status": true}
	if len(fields) != len(want) {
		t.Fatalf("invalid fields = %v, want %v", fields, want)
	}
	for _, f := range fields {
		if !want[f] {
			t.Errorf("unexpected field %q", f)
		}
	}

	isbn10 := "0441172717"
	pages := 688
	status := "FINISHED"
	got, fields, msg := validateImportRow(ImportBookInput{
		Title:  " Dune ",
		Author: " Frank Herbert ",
		ISBN13: &isbn10,
		Pages:  &pages,
		Status: &status,
	})
	if len(fields) > 0 {
		t.Fatalf("unexpected validation error: %v (%s)", fields, msg)
	}
	if got.title != "Dune" || got.author != "Frank Herbert" {
		t.Errorf("trimmed title/author = %q / %q", got.title, got.author)
	}
	if got.isbn13 == nil || *got.isbn13 != "9780441172719" {
		t.Errorf("canonical isbn13 = %v, want 9780441172719", got.isbn13)
	}
	if got.status == nil || *got.status != progress.StatusFinished {
		t.Errorf("status = %v, want finished", got.status)
	}
	if got.label != "Default" {
		t.Errorf("label = %q, want Default", got.label)
	}
}
