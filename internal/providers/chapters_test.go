package providers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSelectAudibleMatch(t *testing.T) {
	products := []audibleProduct{
		{
			ASIN:       "B0SUMMARY1",
			Title:      "Summary of Designing Data-Intensive Applications",
			Authors:    []struct{ Name string `json:"name"` }{{Name: "Quick Reads"}},
			FormatType: "unabridged",
		},
		{
			ASIN:       "B0GS3QJY63",
			Title:      "Designing Data-Intensive Applications, 2nd Edition",
			Authors:    []struct{ Name string `json:"name"` }{{Name: "Martin Kleppmann"}, {Name: "Chris Riccomini"}},
			FormatType: "unabridged",
		},
		{
			ASIN:       "B08VLGDK32",
			Title:      "Designing Data-Intensive Applications",
			Authors:    []struct{ Name string `json:"name"` }{{Name: "Martin Kleppmann"}},
			FormatType: "unabridged",
		},
	}

	if got := selectAudibleMatch(products, "Designing Data-Intensive Applications", "Martin Kleppmann"); got != "B08VLGDK32" {
		t.Fatalf("expected 1st edition B08VLGDK32, got %q", got)
	}
	if got := selectAudibleMatch(products, "Designing Data-Intensive Applications, 2nd Edition", "Martin Kleppmann"); got != "B0GS3QJY63" {
		t.Fatalf("expected 2nd edition B0GS3QJY63, got %q", got)
	}
	if got := selectAudibleMatch(products, "Unrelated Book Title", "Someone Else"); got != "" {
		t.Fatalf("expected empty match for unrelated book, got %q", got)
	}
}

func TestCleanAudibleChapters(t *testing.T) {
	// Normal book (~10 entries): strips audio credits, keeps real chapters.
	normal := cleanAudibleChapters([]string{
		"Opening Credits",
		"Preface",
		"1. An Animal of No Significance",
		"2. The Tree of Knowledge",
		"Afterword",
		"End Credits",
	})
	wantNormal := []string{"Preface", "1. An Animal of No Significance", "2. The Tree of Knowledge", "Afterword"}
	if len(normal) != len(wantNormal) {
		t.Fatalf("normal chapters = %+v, want %v", normal, wantNormal)
	}
	for i, w := range wantNormal {
		if normal[i].Title != w {
			t.Fatalf("chapter %d = %q, want %q", i, normal[i].Title, w)
		}
	}

	// Deep technical book (>40 subheadings): collapses cleanly to Parts + Numbered Chapters + Preface.
	raw := []string{"Opening Credits", "Preface", "I. Foundations of Data Systems", "1. Reliable, Scalable, and Maintainable Applications"}
	for i := range 20 {
		raw = append(raw, fmt.Sprintf("Subheading %d", i+1))
	}
	raw = append(raw, "2. Data Models and Query Languages")
	for i := range 25 {
		raw = append(raw, fmt.Sprintf("Nested topic %d", i+1))
	}
	raw = append(raw, "3. Storage and Retrieval", "End Credits")

	collapsed := cleanAudibleChapters(raw)
	wantCollapsed := []string{
		"Preface",
		"I. Foundations of Data Systems",
		"1. Reliable, Scalable, and Maintainable Applications",
		"2. Data Models and Query Languages",
		"3. Storage and Retrieval",
	}
	if len(collapsed) != len(wantCollapsed) {
		t.Fatalf("collapsed = %+v, want %v", collapsed, wantCollapsed)
	}
	for i, w := range wantCollapsed {
		if collapsed[i].Title != w {
			t.Fatalf("collapsed[%d] = %q, want %q", i, collapsed[i].Title, w)
		}
	}
}

func TestFetchAudibleChaptersFallback(t *testing.T) {
	audible := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/1.0/catalog/products" {
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `{"products":[{"asin":"B08VLGDK32","title":"Designing Data-Intensive Applications","authors":[{"name":"Martin Kleppmann"}],"format_type":"unabridged"}]}`)
	}))
	defer audible.Close()

	audnex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/books/B08VLGDK32/chapters" {
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `{"chapters":[{"title":"Opening Credits"},{"title":"1. Reliable, Scalable, and Maintainable Applications"},{"title":"2. Data Models and Query Languages"},{"title":"Credits"}]}`)
	}))
	defer audnex.Close()

	client := New(nil, Config{OpenLibraryContact: "test@example.com"})
	client.audibleURL = audible.URL
	client.audnexURL = audnex.URL

	chapters := client.fetchAudibleChapters(t.Context(), "Designing Data-Intensive Applications", "Martin Kleppmann")
	if len(chapters) != 2 || chapters[0].Title != "1. Reliable, Scalable, and Maintainable Applications" || chapters[1].Title != "2. Data Models and Query Languages" {
		t.Fatalf("unexpected fetched chapters: %+v", chapters)
	}
}

func TestAuthorLastNameAndAudiblePrecision(t *testing.T) {
	cases := map[string]string{
		"Frank Herbert":                     "herbert",
		"Herbert, Frank":                    "herbert",
		"Tolkien, J. R. R.":                 "tolkien",
		"Martin Kleppmann; Chris Riccomini": "kleppmann",
		"Neil Gaiman and Terry Pratchett":   "gaiman",
		"Neil Gaiman & Terry Pratchett":     "gaiman",
		"Author, First & Second, Other":     "author",
		"Plato":                             "plato",
		"  ":                                "",
	}
	for input, want := range cases {
		if got := authorLastName(input); got != want {
			t.Errorf("authorLastName(%q) = %q, want %q", input, got, want)
		}
	}

	// Sequels and spin-offs must not match short titles.
	sequels := []audibleProduct{
		{
			ASIN:    "B0MESSIAH1",
			Title:   "Dune Messiah",
			Authors: []struct{ Name string `json:"name"` }{{Name: "Frank Herbert"}},
		},
		{
			ASIN:    "B0CHILDRN1",
			Title:   "Children of Dune",
			Authors: []struct{ Name string `json:"name"` }{{Name: "Frank Herbert"}},
		},
	}
	if got := selectAudibleMatch(sequels, "Dune", "Frank Herbert"); got != "" {
		t.Fatalf("Dune matched sequel %q", got)
	}

	// Empty product.Authors must not match when an author is requested.
	noAuthor := []audibleProduct{
		{ASIN: "B0NOAUTH01", Title: "Dune"},
	}
	if got := selectAudibleMatch(noAuthor, "Dune", "Frank Herbert"); got != "" {
		t.Fatalf("empty author matched %q when author was specified", got)
	}

	// "Last, First" author input matches normal "First Last" candidate.
	exact := []audibleProduct{
		{
			ASIN:       "B0DUNE0001",
			Title:      "Dune",
			Authors:    []struct{ Name string `json:"name"` }{{Name: "Frank Herbert"}},
			FormatType: "unabridged",
		},
	}
	if got := selectAudibleMatch(exact, "Dune", "Herbert, Frank"); got != "B0DUNE0001" {
		t.Fatalf("Last, First author failed to match: got %q", got)
	}
}

func TestFetchAudibleChaptersDeduplicatesAndCoalesces(t *testing.T) {
	var audibleCalls, audnexCalls atomic.Int32
	audible := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		audibleCalls.Add(1)
		time.Sleep(20 * time.Millisecond)
		fmt.Fprint(w, `{"products":[]}`)
	}))
	defer audible.Close()

	audnex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		audnexCalls.Add(1)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer audnex.Close()

	client := New(nil, Config{})
	client.audibleURL = audible.URL
	client.audnexURL = audnex.URL

	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if got := client.fetchAudibleChapters(t.Context(), "Dune", ""); len(got) != 0 {
				t.Errorf("unexpected chapters: %+v", got)
			}
		})
	}
	wg.Wait()

	// Concurrent callers coalesce into 1 flight, and empty author + primary == title skips duplicate request.
	if got := audibleCalls.Load(); got != 1 {
		t.Fatalf("audibleCalls = %d, want 1", got)
	}
	if got := audnexCalls.Load(); got != 0 {
		t.Fatalf("audnexCalls = %d, want 0", got)
	}
}
