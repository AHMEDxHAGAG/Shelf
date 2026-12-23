package providers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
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
