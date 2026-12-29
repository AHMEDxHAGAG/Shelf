package main

import (
	"bytes"
	"context"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/providers"
	"github.com/google/uuid"
)

type fakeSuggester struct {
	results map[string]providers.ChapterSuggestion
}

func (f fakeSuggester) SuggestChapters(_ context.Context, q providers.ChapterQuery) providers.ChapterSuggestion {
	if res, ok := f.results[q.Title]; ok {
		return res
	}
	return providers.ChapterSuggestion{Chapters: []providers.Chapter{}}
}

func strPtr(s string) *string { return &s }
func intPtr(n int) *int       { return &n }

func TestParseOptionsDefaultsToDryRun(t *testing.T) {
	opts, err := parseOptions(nil)
	if err != nil {
		t.Fatal(err)
	}
	if !opts.dryRun || opts.allowClearStandalonePage || opts.limit != 50 {
		t.Fatalf("unexpected default options: %+v", opts)
	}
	applied, err := parseOptions([]string{"--apply", "--limit", "10"})
	if err != nil || applied.dryRun || applied.limit != 10 {
		t.Fatalf("unexpected apply options: %+v, err=%v", applied, err)
	}
	if _, err := parseOptions([]string{"--limit", "5000"}); err == nil {
		t.Fatal("expected limit validation error")
	}
	if _, err := parseOptions([]string{"--space-id", "not-a-uuid"}); err == nil {
		t.Fatal("expected invalid space-id error")
	}
}

func TestProcessCandidatesDryRunAndProgressProtection(t *testing.T) {
	candidates := []editionCandidate{
		{
			SpaceID: uuid.New(), BookID: uuid.New(), EditionID: uuid.New(),
			Title: "Introduction to Algorithms", Author: "Thomas H. Cormen",
			ISBN13: strPtr("9780262033848"), Pages: intPtr(1292),
		},
		{
			SpaceID: uuid.New(), BookID: uuid.New(), EditionID: uuid.New(),
			Title: "Page-Tracked Book", Author: "Reader",
			HasStandalonePage: true,
		},
		{
			SpaceID: uuid.New(), BookID: uuid.New(), EditionID: uuid.New(),
			Title: "Obscure Zine", Author: "Unknown",
		},
	}

	suggester := fakeSuggester{
		results: map[string]providers.ChapterSuggestion{
			"Introduction to Algorithms": {
				Source:     strPtr("harvard"),
				MatchLevel: strPtr("isbn"),
				Chapters: []providers.Chapter{
					{Title: "Foundations", StartPage: intPtr(1), EndPage: intPtr(50)},
					{Title: "Sorting", StartPage: intPtr(147), EndPage: intPtr(200)},
					{Title: "Beyond Pages", StartPage: intPtr(9999)}, // exceeding 1292 should strip start_page cleanly
				},
			},
			"Page-Tracked Book": {
				Source:     strPtr("ol"),
				MatchLevel: strPtr("work"),
				Chapters:   []providers.Chapter{{Title: "Ch 1"}, {Title: "Ch 2"}},
			},
		},
	}

	applyCalls := 0
	report, err := processCandidates(t.Context(), candidates, suggester, options{dryRun: true}, func(context.Context, editionCandidate, []providers.Chapter) (bool, error) {
		applyCalls++
		return true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if applyCalls != 0 {
		t.Fatalf("dry run invoked applyFn %d times", applyCalls)
	}
	if report.Scanned != 3 || report.Matched != 1 || report.Applied != 0 || report.SkippedPageTracked != 1 || report.NoData != 1 {
		t.Fatalf("unexpected dry run report: %+v", report)
	}

	// Verify apply mode writes only eligible edition and sanitizes out-of-range page numbers.
	var writtenChapters []providers.Chapter
	applyReport, err := processCandidates(t.Context(), candidates, suggester, options{dryRun: false}, func(_ context.Context, _ editionCandidate, chs []providers.Chapter) (bool, error) {
		applyCalls++
		writtenChapters = chs
		return true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if applyCalls != 1 || applyReport.Applied != 1 || applyReport.SkippedPageTracked != 1 {
		t.Fatalf("unexpected apply report: %+v, calls=%d", applyReport, applyCalls)
	}
	if len(writtenChapters) != 3 || writtenChapters[2].StartPage != nil {
		t.Fatalf("expected out-of-bounds start_page stripped, got %+v", writtenChapters)
	}

	var buf bytes.Buffer
	if err := writeReport(&buf, applyReport, false); err != nil || buf.Len() == 0 {
		t.Fatalf("writeReport text failed: err=%v", err)
	}
}

func TestReviewedEditsFailClosed(t *testing.T) {
	candidate := editionCandidate{EditionID: uuid.New(), Title: "Example", EditionVersion: 3}
	source := fakeSuggester{map[string]providers.ChapterSuggestion{"Example": {Chapters: []providers.Chapter{{Title: "Original"}}}}}
	candidates := []editionCandidate{candidate, {EditionID: uuid.New(), Title: "Example"}}
	preview, err := processCandidates(t.Context(), candidates, source, options{dryRun: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	opts := options{reviewed: map[uuid.UUID]itemReport{candidate.EditionID: preview.Items[0]}}
	writes := 0
	write := func(context.Context, editionCandidate, []providers.Chapter) (bool, error) { writes++; return true, nil }
	if _, err = processCandidates(t.Context(), candidates, source, opts, write); err != nil || writes != 1 {
		t.Fatalf("selection: %v writes %d", err, writes)
	}
	source.results["Example"].Chapters[0].Title = "Changed"
	if _, err = processCandidates(t.Context(), candidates, source, opts, write); err == nil || writes != 1 {
		t.Fatal("applied changed content")
	}
}
