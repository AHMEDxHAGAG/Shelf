package portfolio

import (
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestBuildPortfolioCapsFinishedBooksAndPreservesStats(t *testing.T) {
	const totalFinished = maxFinishedBooks + 25
	const totalReading = maxCurrentlyReading + 5
	pagesPerBook := 100
	baseTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

	rows := make([]trackedBookRow, 0, totalFinished+totalReading)
	for i := range totalFinished {
		lastRead := baseTime.Add(time.Duration(i) * time.Minute)
		pages := pagesPerBook
		rows = append(rows, trackedBookRow{
			SpaceID:           uuid.New(),
			BookID:            uuid.New(),
			Title:             fmt.Sprintf("Finished %03d", i),
			Author:            "Author",
			NormTitle:         fmt.Sprintf("finished %03d", i),
			NormAuthor:        "author",
			EditionLabel:      "Paperback",
			Pages:             &pages,
			TotalChapters:     10,
			CompletedChapters: 10,
			LastReadAt:        &lastRead,
			Status:            "finished",
		})
	}
	for i := range totalReading {
		lastRead := baseTime.Add(time.Duration(i) * time.Minute)
		pages := 200
		rows = append(rows, trackedBookRow{
			SpaceID:           uuid.New(),
			BookID:            uuid.New(),
			Title:             fmt.Sprintf("Reading %02d", i),
			Author:            "Author",
			NormTitle:         fmt.Sprintf("reading %02d", i),
			NormAuthor:        "author",
			EditionLabel:      "Paperback",
			Pages:             &pages,
			TotalChapters:     10,
			CompletedChapters: 3,
			LastReadAt:        &lastRead,
			Status:            "reading",
		})
	}

	result := buildPortfolio(profileRow{DisplayName: "Reader", PortfolioPublic: true}, rows)
	if len(result.FinishedBooks) != maxFinishedBooks {
		t.Fatalf("len(FinishedBooks) = %d, want cap %d", len(result.FinishedBooks), maxFinishedBooks)
	}
	if len(result.CurrentlyReading) != maxCurrentlyReading {
		t.Fatalf("len(CurrentlyReading) = %d, want cap %d", len(result.CurrentlyReading), maxCurrentlyReading)
	}
	if result.Stats.BooksFinished != totalFinished {
		t.Fatalf("Stats.BooksFinished = %d, want full count %d", result.Stats.BooksFinished, totalFinished)
	}
	if result.Stats.PagesRead != totalFinished*pagesPerBook {
		t.Fatalf("Stats.PagesRead = %d, want %d", result.Stats.PagesRead, totalFinished*pagesPerBook)
	}
	if result.Stats.CurrentlyReading != totalReading {
		t.Fatalf("Stats.CurrentlyReading = %d, want full count %d", result.Stats.CurrentlyReading, totalReading)
	}
	// Newest finished book should be kept at index 0.
	if result.FinishedBooks[0].Title != fmt.Sprintf("Finished %03d", totalFinished-1) {
		t.Fatalf("FinishedBooks[0].Title = %q, want newest finished book", result.FinishedBooks[0].Title)
	}
}
