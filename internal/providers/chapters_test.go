package providers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAuthorLastNameAndStrictTitleMatch(t *testing.T) {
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

	// Sequels, companions, and wrong editions must not match.
	rejectPairs := [][2]string{
		{"Dune Messiah", "Dune"},
		{"Children of Dune", "Dune"},
		{"Cambridge companion to Pride and prejudice", "Pride and Prejudice"},
		{"Gatsby affair: Scott, Zelda, and the betrayal", "The Great Gatsby"},
		{"Summary of Atomic Habits", "Atomic Habits"},
		{"Programming Ruby 1.9: the pragmatic programmers' guide", "The Pragmatic Programmer"},
		{"Designing Data-Intensive Applications, 2nd Edition", "Designing Data-Intensive Applications, 1st Edition"},
		{"The Art of Computer Programming, Volume 2", "The Art of Computer Programming, Volume 1"},
	}
	for _, pair := range rejectPairs {
		if _, ok := matchBookTitleScore(pair[0], pair[1]); ok {
			t.Errorf("matchBookTitleScore(%q, %q) unexpectedly matched", pair[0], pair[1])
		}
	}

	acceptPairs := [][2]string{
		{"Dune", "Dune"},
		{"Structure and interpretation of computer programs", "Structure and Interpretation of Computer Programs"},
		{"The elements of style", "The Elements of Style"},
		{"Designing Data-Intensive Applications, 2nd Edition", "Designing Data-Intensive Applications, 2nd Edition"},
	}
	for _, pair := range acceptPairs {
		if _, ok := matchBookTitleScore(pair[0], pair[1]); !ok {
			t.Errorf("matchBookTitleScore(%q, %q) failed to match", pair[0], pair[1])
		}
	}
}

func TestParseStructuredTOCText(t *testing.T) {
	// MARC 505 "--" delimited ToC (Harvard LibraryCloud / LoC style).
	marc := "Foreword xi -- Preface xv -- 1 Building Abstractions with Procedures 1 -- 2 Building Abstractions with Data 79 -- 3 Modularity, Objects, and State 217 -- Index 635"
	chs := parseStructuredTOCText(marc)
	if len(chs) != 5 {
		t.Fatalf("expected 5 chapters (index stripped), got %+v", chs)
	}
	if chs[2].Title != "1 Building Abstractions with Procedures" || chs[2].StartPage == nil || *chs[2].StartPage != 1 {
		t.Fatalf("unexpected chapter 2: %+v", chs[2])
	}
	if chs[3].Title != "2 Building Abstractions with Data" || chs[3].StartPage == nil || *chs[3].StartPage != 79 {
		t.Fatalf("unexpected chapter 3: %+v", chs[3])
	}

	// Prose notes must be rejected (no hallucinated chapters).
	for _, note := range []string{
		`Includes a postscript, "Náš soudruh, Winston Smith" by Milan Šimečka.`,
		`Includes bibliographical references and index.`,
		`Single item only`,
	} {
		if got := parseStructuredTOCText(note); len(got) != 0 {
			t.Errorf("prose note %q unexpectedly parsed as chapters: %+v", note, got)
		}
	}

	// Deep technical ToC (>40 entries with subsections) collapses to top-level chapters.
	var parts []string
	parts = append(parts, "Preface", "Chapter 1: Foundations")
	for i := 1; i <= 25; i++ {
		parts = append(parts, fmt.Sprintf("1.%d Subsection %d", i, i))
	}
	parts = append(parts, "Chapter 2: Data Models")
	for i := 1; i <= 25; i++ {
		parts = append(parts, fmt.Sprintf("2.%d Subsection %d", i, i))
	}
	parts = append(parts, "Chapter 3: Storage", "Index")
	collapsed := parseStructuredTOCText(joinWith(parts, " -- "))
	want := []string{"Preface", "Chapter 1: Foundations", "Chapter 2: Data Models", "Chapter 3: Storage"}
	if len(collapsed) != len(want) {
		t.Fatalf("collapsed = %+v, want %v", collapsed, want)
	}
	for i, w := range want {
		if collapsed[i].Title != w {
			t.Fatalf("collapsed[%d] = %q, want %q", i, collapsed[i].Title, w)
		}
	}
}

func joinWith(items []string, sep string) string {
	out := ""
	for i, item := range items {
		if i > 0 {
			out += sep
		}
		out += item
	}
	return out
}

func TestSafeLoCTocURL(t *testing.T) {
	if got := safeLoCTocURL("http://www.loc.gov/catdir/toc/mh022/96017756.html", defaultLoCTocURL); got != "https://www.loc.gov/catdir/toc/mh022/96017756.html" {
		t.Fatalf("got %q", got)
	}
	if got := safeLoCTocURL("https://catdir.loc.gov/catdir/toc/ecip0812/2008024750.html", defaultLoCTocURL); got != "https://www.loc.gov/catdir/toc/ecip0812/2008024750.html" {
		t.Fatalf("got %q", got)
	}
	for _, bad := range []string{
		"https://evil.example/catdir/toc/1.html",
		"https://www.loc.gov/other/path.html",
		"https://www.loc.gov/catdir/toc/../../etc/passwd",
		"https://user:pass@www.loc.gov/catdir/toc/1.html",
		"javascript:alert(1)",
	} {
		if got := safeLoCTocURL(bad, defaultLoCTocURL); got != "" {
			t.Errorf("unsafe URL %q allowed as %q", bad, got)
		}
	}
}

func TestParseTOCExpandsMARC505AndCollapsesLevels(t *testing.T) {
	// Single-entry MARC 505 packed string in Open Library
	marcRaw := json.RawMessage(`[{"title":"1. Intro -- 2. Methods -- 3. Results"}]`)
	chs, _ := parseTOC(marcRaw)
	if len(chs) != 3 || chs[0].Title != "1. Intro" || chs[2].Title != "3. Results" {
		t.Fatalf("MARC 505 OL expansion = %+v", chs)
	}

	// Deep nested Open Library TOC (>40 items with level 0 and level 1) collapses to level 0
	var items []map[string]any
	for ch := 1; ch <= 5; ch++ {
		items = append(items, map[string]any{"title": fmt.Sprintf("Chapter %d", ch), "level": 0, "pagenum": ch * 20})
		for sub := 1; sub <= 10; sub++ {
			items = append(items, map[string]any{"title": fmt.Sprintf("Section %d.%d", ch, sub), "level": 1, "pagenum": ch*20 + sub})
		}
	}
	raw, _ := json.Marshal(items)
	collapsed, _ := parseTOC(raw)
	if len(collapsed) != 5 || collapsed[0].Title != "Chapter 1" || collapsed[0].StartPage == nil || *collapsed[0].StartPage != 20 {
		t.Fatalf("deep OL collapse = %+v", collapsed)
	}
}

func TestBestOpenLibraryTOCLanguageMatching(t *testing.T) {
	frenchEntries := []olEdition{
		{
			Key:       "/books/OL1M",
			Title:     "Le Petit Prince",
			Languages: []olKey{{Key: "/languages/fre"}},
			TOC:       json.RawMessage(`[{"title":"Chapitre I"},{"title":"Chapitre II"}]`),
		},
	}
	// French ISBN matches French edition cleanly.
	chs, _ := bestOpenLibraryTOC(frenchEntries, "Le Petit Prince", "9782070612758", nil)
	if len(chs) != 2 || chs[0].Title != "Chapitre I" {
		t.Fatalf("French edition matching failed: %+v", chs)
	}
	// English ISBN must NOT adopt a foreign-language edition ToC.
	wrongLang, _ := bestOpenLibraryTOC(frenchEntries, "The Little Prince", "9780156012195", nil)
	if len(wrongLang) != 0 {
		t.Fatalf("English ISBN unexpectedly adopted French TOC: %+v", wrongLang)
	}
	// Non-Latin script (Arabic) matches Arabic edition cleanly without forcing English.
	arabicEntries := []olEdition{
		{
			Key:       "/books/OL2M",
			Title:     "ألف ليلة وليلة",
			Languages: []olKey{{Key: "/languages/ara"}},
			TOC:       json.RawMessage(`[{"title":"الليلة الأولى"},{"title":"الليلة الثانية"}]`),
		},
	}
	arChs, _ := bestOpenLibraryTOC(arabicEntries, "ألف ليلة وليلة", "", nil)
	if len(arChs) != 2 {
		t.Fatalf("Arabic edition matching failed: %+v", arChs)
	}
}

func TestSuggestChaptersPriorityAndSources(t *testing.T) {
	t.Run("Open Library direct edition wins first", func(t *testing.T) {
		var harvardCalls atomic.Int32
		ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/books/OL26222911M.json" {
				fmt.Fprint(w, `{"key":"/books/OL26222911M","table_of_contents":[{"title":"Clean Code","pagenum":"1"},{"title":"Meaningful Names","pagenum":"17"}]}`)
				return
			}
			w.WriteHeader(404)
		}))
		defer ol.Close()
		harv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			harvardCalls.Add(1)
			w.WriteHeader(404)
		}))
		defer harv.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = ol.URL, harv.URL, "", "", ""
		got := c.SuggestChapters(t.Context(), ChapterQuery{
			Title:       "Clean Code",
			OLEditionID: "OL26222911M",
			ISBN13:      "9780132350884",
		})
		if got.Source == nil || *got.Source != "ol" || got.MatchLevel == nil || *got.MatchLevel != "edition" || len(got.Chapters) != 2 {
			t.Fatalf("got %+v", got)
		}
		if got.Chapters[1].StartPage == nil || *got.Chapters[1].StartPage != 17 {
			t.Fatalf("expected start_page 17, got %+v", got.Chapters[1])
		}
		if harvardCalls.Load() != 0 {
			t.Fatalf("expected Harvard not called when OL edition succeeded")
		}
	})

	t.Run("Harvard LibraryCloud exact ISBN match", func(t *testing.T) {
		ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(404)
		}))
		defer ol.Close()
		harv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Query().Get("identifier") == "9780262033848" {
				fmt.Fprint(w, `{"items":{"mods":{"titleInfo":{"title":"Introduction to algorithms"},"tableOfContents":"The role of algorithms in computing -- Getting started -- Growth of functions"}}}`)
				return
			}
			fmt.Fprint(w, `{"items":{}}`)
		}))
		defer harv.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = ol.URL, harv.URL, "", "", ""
		got := c.SuggestChapters(t.Context(), ChapterQuery{
			Title:  "Introduction to Algorithms",
			Author: "Thomas H. Cormen",
			ISBN13: "9780262033848",
		})
		if got.Source == nil || *got.Source != "harvard" || got.MatchLevel == nil || *got.MatchLevel != "isbn" || len(got.Chapters) != 3 {
			t.Fatalf("got %+v", got)
		}
		if got.Chapters[0].Title != "The role of algorithms in computing" {
			t.Fatalf("unexpected chapter 0: %+v", got.Chapters[0])
		}
	})

	t.Run("Library of Congress MODS and catdir/toc via LCCN from OL ISBN", func(t *testing.T) {
		var locSrv *httptest.Server
		locSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/96017756/mods":
				fmt.Fprintf(w, `<mods><location><url>%s/catdir/toc/mh022/96017756.html</url></location></mods>`, locSrv.URL)
			case "/catdir/toc/mh022/96017756.html":
				fmt.Fprint(w, `<html><body><pre>
1 Building Abstractions with Procedures
2 Building Abstractions with Data
3 Modularity, Objects, and State
</pre></body></html>`)
			default:
				w.WriteHeader(404)
			}
		}))
		defer locSrv.Close()

		ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/isbn/9780262510875.json" {
				fmt.Fprint(w, `{"key":"/books/OL15495574M","lccn":["96017756"]}`)
				return
			}
			w.WriteHeader(404)
		}))
		defer ol.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = ol.URL, "", locSrv.URL, locSrv.URL, ""
		got := c.SuggestChapters(t.Context(), ChapterQuery{
			Title:  "Structure and Interpretation of Computer Programs",
			Author: "Harold Abelson",
			ISBN13: "9780262510875",
		})
		if got.Source == nil || *got.Source != "loc" || got.MatchLevel == nil || *got.MatchLevel != "lccn" || len(got.Chapters) != 3 {
			t.Fatalf("got %+v", got)
		}
		if got.Chapters[0].Title != "1 Building Abstractions with Procedures" {
			t.Fatalf("unexpected chapter 0: %+v", got.Chapters[0])
		}
	})

	t.Run("Crossref exact ISBN book chapters sorted by page", func(t *testing.T) {
		xref := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprint(w, `{"message":{"items":[
				{"title":["Front Matter"],"DOI":"10.1007/978-3-319-24277-4_0","page":"i-x"},
				{"title":["Themes"],"DOI":"10.1007/978-3-319-24277-4_8","page":"169-186"},
				{"title":["Getting Started"],"DOI":"10.1007/978-3-319-24277-4_2","page":"11-31"},
				{"title":["Scales"],"DOI":"10.1007/978-3-319-24277-4_6","page":"109-145"}
			]}}`)
		}))
		defer xref.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = "", "", "", "", xref.URL
		got := c.SuggestChapters(t.Context(), ChapterQuery{
			Title:  "ggplot2",
			ISBN13: "9783319242774",
		})
		if got.Source == nil || *got.Source != "crossref" || got.MatchLevel == nil || *got.MatchLevel != "isbn" || len(got.Chapters) != 3 {
			t.Fatalf("got %+v", got)
		}
		if got.Chapters[0].Title != "Getting Started" || *got.Chapters[0].StartPage != 11 || *got.Chapters[0].EndPage != 31 {
			t.Fatalf("unexpected chapter 0: %+v", got.Chapters[0])
		}
		if got.Chapters[2].Title != "Themes" || *got.Chapters[2].StartPage != 169 {
			t.Fatalf("unexpected chapter 2: %+v", got.Chapters[2])
		}
	})

	t.Run("Harvard title+author rejects companion and wrong author", func(t *testing.T) {
		harv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprint(w, `{"items":{"mods":[
				{"titleInfo":{"title":"Cambridge companion to Pride and prejudice"},"name":[{"namePart":"Keymer, Thomas"}],"tableOfContents":"Narrative -- Character -- Philosophy"},
				{"titleInfo":{"title":"Pride and Prejudice"},"name":[{"namePart":"Someone Else"}],"tableOfContents":"Ch 1 -- Ch 2"}
			]}}`)
		}))
		defer harv.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = "", harv.URL, "", "", ""
		got := c.SuggestChapters(t.Context(), ChapterQuery{
			Title:  "Pride and Prejudice",
			Author: "Jane Austen",
		})
		if got.Source != nil || len(got.Chapters) != 0 {
			t.Fatalf("expected graceful empty result for mismatched records, got %+v", got)
		}
	})

	t.Run("Concurrent callers coalesce into single flight", func(t *testing.T) {
		var calls atomic.Int32
		harv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			time.Sleep(25 * time.Millisecond)
			fmt.Fprint(w, `{"items":{}}`)
		}))
		defer harv.Close()

		c := New(nil, Config{})
		c.olURL, c.harvardURL, c.locURL, c.locTocURL, c.crossrefURL = "", harv.URL, "", "", ""

		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() {
				got := c.SuggestChapters(t.Context(), ChapterQuery{Title: "Missing Book", Author: "Jane Doe"})
				if len(got.Chapters) != 0 {
					t.Errorf("unexpected chapters: %+v", got)
				}
			})
		}
		wg.Wait()
		if got := calls.Load(); got != 1 {
			t.Fatalf("harvard calls = %d, want 1", got)
		}
	})
}

func TestChapterSuggestCacheDistinguishesLibraryOfCongressEditions(t *testing.T) {
	q := ChapterQuery{Title: "Field guide", LCCNs: []string{"2024123456"}}
	first := chapterSuggestCacheKey(q)
	q.LCCNs = []string{"2024-123456", "2024123456"}
	if chapterSuggestCacheKey(q) != first {
		t.Fatal("equivalent identifiers should use the same cache entry")
	}
	q.LCCNs = []string{"2025123456"}
	if chapterSuggestCacheKey(q) == first {
		t.Fatal("different editions shared the same cache entry")
	}
}
