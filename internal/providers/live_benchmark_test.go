package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// TestLiveTOCCoverageBenchmark reproduces before/after ToC coverage against live
// public bibliographic sources over a representative sample of books.
// Skipped by default in unit/CI runs; run explicitly with:
//
//	SHELF_LIVE_TOC_BENCHMARK=1 go test -v -run TestLiveTOCCoverageBenchmark ./internal/providers
func TestLiveTOCCoverageBenchmark(t *testing.T) {
	if os.Getenv("SHELF_LIVE_TOC_BENCHMARK") != "1" {
		t.Skip("set SHELF_LIVE_TOC_BENCHMARK=1 to run live ToC coverage benchmark")
	}

	type sampleBook struct {
		Category    string `json:"category"`
		Title       string `json:"title"`
		Author      string `json:"author"`
		ISBN13      string `json:"isbn13,omitempty"`
		OLWorkID    string `json:"ol_work_id,omitempty"`
		OLEditionID string `json:"ol_edition_id,omitempty"`
		ExpectNoHit bool   `json:"expect_no_hit,omitempty"`
	}

	books := []sampleBook{
		// Populated / Direct OL ISBN or Edition
		{Category: "tech", Title: "Clean Code", Author: "Robert C. Martin", ISBN13: "9780132350884", OLWorkID: "OL17618370W", OLEditionID: "OL26222911M"},
		{Category: "tech", Title: "The Pragmatic Programmer", Author: "David Thomas", ISBN13: "9780135957059", OLWorkID: "OL46203652W"},
		// Technical / CS / Academic
		{Category: "tech", Title: "Introduction to Algorithms", Author: "Thomas H. Cormen", ISBN13: "9780262033848", OLWorkID: "OL4781294W"},
		{Category: "tech", Title: "Structure and Interpretation of Computer Programs", Author: "Harold Abelson", ISBN13: "9780262510875", OLWorkID: "OL3267304W"},
		{Category: "academic", Title: "Deep Learning", Author: "Ian Goodfellow", ISBN13: "9780262035613"},
		{Category: "academic", Title: "ggplot2: Elegant Graphics for Data Analysis", Author: "Hadley Wickham", ISBN13: "9783319242774"},
		{Category: "tech", Title: "Computer Systems: A Programmer's Perspective", Author: "Randal E. Bryant", ISBN13: "9780134092669"},
		{Category: "tech", Title: "Designing Data-Intensive Applications", Author: "Martin Kleppmann", ISBN13: "9781449373320", OLWorkID: "OL19293745W"},
		// Non-fiction / Philosophy
		{Category: "nonfiction", Title: "Atomic Habits", Author: "James Clear", ISBN13: "9780735211292", OLWorkID: "OL17930368W"},
		{Category: "nonfiction", Title: "Sapiens", Author: "Yuval Noah Harari", ISBN13: "9780062316097"},
		{Category: "nonfiction", Title: "Thinking, Fast and Slow", Author: "Daniel Kahneman", ISBN13: "9780374533557"},
		{Category: "nonfiction", Title: "The Elements of Style", Author: "William Strunk Jr.", ISBN13: "9780205309023"},
		{Category: "philosophy", Title: "Meditations", Author: "Marcus Aurelius", ISBN13: "9780812968255"},
		// Classics / Sci-Fi
		{Category: "classic", Title: "Frankenstein", Author: "Mary Shelley", ISBN13: "9780141439471", OLWorkID: "OL450063W"},
		{Category: "scifi", Title: "The Left Hand of Darkness", Author: "Ursula K. Le Guin", ISBN13: "9780441478125", OLWorkID: "OL59800W"},
		{Category: "classic", Title: "Dune", Author: "Frank Herbert", ISBN13: "9780441172719", OLWorkID: "OL893414W"},
		{Category: "classic", Title: "1984", Author: "George Orwell", ISBN13: "9780451524935", OLWorkID: "OL1168083W"},
		{Category: "classic", Title: "Pride and Prejudice", Author: "Jane Austen", ISBN13: "9780141439518", OLWorkID: "OL66554W"},
		{Category: "classic", Title: "The Great Gatsby", Author: "F. Scott Fitzgerald", ISBN13: "9780743273565", OLWorkID: "OL468431W"},
		{Category: "classic", Title: "The Hobbit", Author: "J. R. R. Tolkien", ISBN13: "9780547928227"},
		// Modern fiction (limitation / sparse public ToC)
		{Category: "modern", Title: "Project Hail Mary", Author: "Andy Weir", ISBN13: "9780593135204"},
		// Missing & mismatched guardrails (must return 0 chapters)
		{Category: "missing", Title: "Nonexistent Private Notebook XYZ 2099", Author: "Jane Unknown", ISBN13: "9780306406157", ExpectNoHit: true},
		{Category: "mismatched", Title: "Pride and Prejudice", Author: "Wrong Author Nobody", ExpectNoHit: true},
	}

	probeOldOLWorkOnly := func(ctx context.Context, hc *http.Client, workID string) int {
		if workID == "" {
			return 0
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://openlibrary.org/works/"+workID+"/editions.json?limit=100", nil)
		if err != nil {
			return 0
		}
		req.Header.Set("User-Agent", "Shelf/1.0 (toc-audit@readonshelf.example)")
		res, err := hc.Do(req)
		if err != nil {
			return 0
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return 0
		}
		var decoded struct {
			Entries []olEdition `json:"entries"`
		}
		if json.NewDecoder(res.Body).Decode(&decoded) != nil {
			return 0
		}
		best := 0
		for _, ed := range decoded.Entries {
			if !ed.english() {
				continue
			}
			chs, _ := parseTOC(ed.TOC)
			if len(chs) > best {
				best = len(chs)
			}
		}
		return best
	}

	client := New(nil, Config{OpenLibraryContact: "toc-audit@readonshelf.example"})
	oldHTTP := &http.Client{Timeout: 4 * time.Second}

	realTotal, beforeHits, afterHits, falsePositives := 0, 0, 0, 0
	bySource := map[string]int{}
	byMatch := map[string]int{}

	for _, b := range books {
		ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
		beforeCount := 0
		if !b.ExpectNoHit && b.OLWorkID != "" {
			beforeCount = probeOldOLWorkOnly(ctx, oldHTTP, b.OLWorkID)
		}
		t0 := time.Now()
		sugg := client.SuggestChapters(ctx, ChapterQuery{
			Title:       b.Title,
			Author:      b.Author,
			ISBN13:      b.ISBN13,
			OLWorkID:    b.OLWorkID,
			OLEditionID: b.OLEditionID,
		})
		ms := time.Since(t0).Milliseconds()
		cancel()

		src, lvl, first := "-", "-", ""
		if sugg.Source != nil {
			src = *sugg.Source
		}
		if sugg.MatchLevel != nil {
			lvl = *sugg.MatchLevel
		}
		if len(sugg.Chapters) > 0 {
			first = sugg.Chapters[0].Title
		}
		if b.ExpectNoHit {
			if len(sugg.Chapters) > 0 {
				falsePositives++
				t.Errorf("guardrail book %q unexpectedly matched %d chapters from %s (%s): %q", b.Title, len(sugg.Chapters), src, lvl, first)
			}
		} else {
			realTotal++
			if beforeCount > 0 {
				beforeHits++
			}
			if len(sugg.Chapters) > 0 {
				afterHits++
				bySource[src]++
				byMatch[lvl]++
			}
		}
		t.Logf("[%s] %-46s | before_ol=%3d | after=%3d (%-8s %-12s %4dms) | %s",
			b.Category, truncateBench(b.Title, 46), beforeCount, len(sugg.Chapters), src, lvl, ms, truncateBench(first, 48))
	}

	t.Logf("SUMMARY: real_books=%d before_ol_work_hits=%d (%.1f%%) after_authoritative_hits=%d (%.1f%%) negative_false_positives=%d by_source=%v by_match=%v",
		realTotal, beforeHits, pct(beforeHits, realTotal), afterHits, pct(afterHits, realTotal), falsePositives, bySource, byMatch)
}

func pct(n, d int) float64 {
	if d == 0 {
		return 0
	}
	return float64(n) * 100 / float64(d)
}

func truncateBench(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return fmt.Sprintf("%s…", string(r[:n-1]))
}
