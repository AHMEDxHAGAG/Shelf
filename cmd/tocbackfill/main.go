package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"reflect"
	"strings"
	"syscall"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/providers"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type options struct {
	dryRun                   bool
	apply                    bool
	allowClearStandalonePage bool
	jsonOutput               bool
	limit                    int
	delay                    time.Duration
	spaceID                  *uuid.UUID
	reviewed                 map[uuid.UUID]itemReport
}

type editionCandidate struct {
	SpaceID           uuid.UUID
	BookID            uuid.UUID
	EditionID         uuid.UUID
	EditionVersion    int64
	Title             string
	Author            string
	OLWorkID          *string
	OLEditionID       *string
	ISBN13            *string
	Pages             *int
	HasStandalonePage bool
}

type itemReport struct {
	SpaceID      uuid.UUID           `json:"space_id"`
	BookID       uuid.UUID           `json:"book_id"`
	EditionID    uuid.UUID           `json:"edition_id"`
	Title        string              `json:"title"`
	Author       string              `json:"author"`
	ISBN13       *string             `json:"isbn13,omitempty"`
	Outcome      string              `json:"outcome"`
	Source       *string             `json:"source,omitempty"`
	MatchLevel   *string             `json:"match_level,omitempty"`
	ChapterCount int                 `json:"chapter_count"`
	Chapters     []providers.Chapter `json:"chapters,omitempty"`
	Version      int64               `json:"version"`
}

type summaryReport struct {
	DryRun             bool           `json:"dry_run"`
	Scanned            int            `json:"scanned"`
	Matched            int            `json:"matched"`
	Applied            int            `json:"applied"`
	NoData             int            `json:"no_data"`
	SkippedPageTracked int            `json:"skipped_page_tracked"`
	SkippedConcurrent  int            `json:"skipped_concurrent"`
	BySource           map[string]int `json:"by_source"`
	ByMatchLevel       map[string]int `json:"by_match_level"`
	Items              []itemReport   `json:"items"`
}

type chapterSuggester interface {
	SuggestChapters(ctx context.Context, q providers.ChapterQuery) providers.ChapterSuggestion
}

func main() {
	opts, err := parseOptions(os.Args[1:])
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, opts, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func parseOptions(args []string) (options, error) {
	fs := flag.NewFlagSet("tocbackfill", flag.ContinueOnError)
	var opts options
	var rawSpaceID, reviewFile string
	fs.StringVar(&reviewFile, "reviewed", "", "JSON audit report restricted to selected items, requires --space-id. Apply only exact matches.")
	fs.BoolVar(&opts.dryRun, "dry-run", true, "audit missing ToCs without writing to the database (default true)")
	fs.BoolVar(&opts.apply, "apply", false, "explicitly enable database writes for editions with 0 chapters (overrides --dry-run)")
	fs.BoolVar(&opts.allowClearStandalonePage, "allow-clear-standalone-page", false, "allow filling chapters on 0-chapter editions that have active standalone page tracking (default false to preserve progress)")
	fs.BoolVar(&opts.jsonOutput, "json", false, "emit structured JSON report to stdout")
	fs.IntVar(&opts.limit, "limit", 50, "maximum number of 0-chapter editions to inspect (1..1000)")
	fs.DurationVar(&opts.delay, "delay", 500*time.Millisecond, "pause between editions to respect provider rate limits")
	fs.StringVar(&rawSpaceID, "space-id", "", "optional space UUID to restrict backfill scope")
	if err := fs.Parse(args); err != nil {
		return options{}, err
	}
	if opts.apply {
		opts.dryRun = false
	}
	if opts.limit < 1 || opts.limit > 1000 {
		return options{}, errors.New("--limit must be between 1 and 1000")
	}
	if opts.delay < 0 {
		return options{}, errors.New("--delay must be non-negative")
	}
	if strings.TrimSpace(rawSpaceID) != "" {
		parsed, err := uuid.Parse(strings.TrimSpace(rawSpaceID))
		if err != nil {
			return options{}, fmt.Errorf("invalid --space-id: %w", err)
		}
		opts.spaceID = &parsed
	}
	if reviewFile != "" {
		if opts.spaceID == nil || opts.allowClearStandalonePage {
			return options{}, errors.New("reviewed runs require --space-id and preserve standalone tracking")
		}
		raw, err := os.ReadFile(reviewFile)
		if err != nil {
			return options{}, err
		}
		var report summaryReport
		if err = json.Unmarshal(raw, &report); err != nil {
			return options{}, err
		}
		if !report.DryRun || len(report.Items) == 0 {
			return options{}, errors.New("expected selected items from a dry run")
		}
		opts.reviewed = make(map[uuid.UUID]itemReport)
		for _, item := range report.Items {
			if item.SpaceID != *opts.spaceID || item.Outcome != "would_apply" || (opts.apply && len(item.Chapters) == 0) {
				return options{}, errors.New("invalid reviewed item or missing chapter preview")
			}
			opts.reviewed[item.EditionID] = item
		}
	}
	return opts, nil
}

func run(ctx context.Context, opts options, out io.Writer) error {
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL_DIRECT"))
	}
	if dsn == "" {
		return errors.New("configure DATABASE_URL or DATABASE_URL_DIRECT")
	}
	database, err := db.Open(ctx, dsn)
	if err != nil {
		return err
	}
	defer database.Close()

	contact := strings.TrimSpace(os.Getenv("OPENLIBRARY_CONTACT_EMAIL"))
	if contact == "" {
		contact = strings.TrimSpace(os.Getenv("OPEN_LIBRARY_CONTACT"))
	}
	client := providers.New(database, providers.Config{
		OpenLibraryContact: contact,
		GoogleBooksAPIKey:  os.Getenv("GOOGLE_BOOKS_API_KEY"),
	})

	candidates, err := loadMissingChapterEditions(ctx, database, opts.spaceID, opts.limit)
	if err != nil {
		return err
	}

	report, err := processCandidates(ctx, candidates, client, opts, func(ctx context.Context, cand editionCandidate, chapters []providers.Chapter) (bool, error) {
		return applyEditionChapters(ctx, database, cand, chapters, opts.allowClearStandalonePage)
	})
	if err != nil {
		return err
	}
	return writeReport(out, report, opts.jsonOutput)
}

func loadMissingChapterEditions(ctx context.Context, database *db.DB, spaceID *uuid.UUID, limit int) ([]editionCandidate, error) {
	qCtx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()

	rows, err := database.Query(qCtx, `SELECT
		e.space_id, e.book_id, e.id, e.version,
		b.title, b.author, b.ol_work_id, e.ol_edition_id, e.isbn13, e.pages,
		EXISTS (
			SELECT 1 FROM shelf.tracking t
			WHERE t.space_id = e.space_id AND t.book_id = e.book_id AND t.edition_id = e.id
			  AND t.page_chapter_id IS NULL AND t.current_page IS NOT NULL
		) AS has_standalone_page
	FROM shelf.editions e
	JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
	WHERE b.active
	  AND ($1::uuid IS NULL OR e.space_id = $1)
	  AND NOT EXISTS (
		SELECT 1 FROM shelf.chapters c
		WHERE c.edition_id = e.id AND c.retired_at IS NULL
	  )
	ORDER BY b.created_at, b.id, e.created_at, e.id
	LIMIT $2`, spaceID, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (editionCandidate, error) {
		var c editionCandidate
		err := row.Scan(
			&c.SpaceID, &c.BookID, &c.EditionID, &c.EditionVersion,
			&c.Title, &c.Author, &c.OLWorkID, &c.OLEditionID, &c.ISBN13, &c.Pages,
			&c.HasStandalonePage,
		)
		return c, err
	})
}

func sanitizeChaptersForEdition(chapters []providers.Chapter, editionPages *int) []providers.Chapter {
	out := make([]providers.Chapter, 0, min(len(chapters), 1000))
	for _, ch := range chapters {
		if len(out) >= 1000 {
			break
		}
		title := strings.TrimSpace(ch.Title)
		if title == "" {
			continue
		}
		sp, ep := ch.StartPage, ch.EndPage
		if sp != nil && (*sp < 1 || *sp > 100000 || (editionPages != nil && *sp > *editionPages)) {
			sp = nil
		}
		if ep != nil && (*ep < 1 || *ep > 100000 || (editionPages != nil && *ep > *editionPages)) {
			ep = nil
		}
		if sp != nil && ep != nil && *ep < *sp {
			ep = nil
		}
		out = append(out, providers.Chapter{Title: title, StartPage: sp, EndPage: ep})
	}
	return out
}

func applyEditionChapters(ctx context.Context, database *db.DB, cand editionCandidate, chapters []providers.Chapter, allowClearStandalonePage bool) (bool, error) {
	safeChapters := sanitizeChaptersForEdition(chapters, cand.Pages)
	if len(safeChapters) == 0 {
		return false, nil
	}
	applied := false
	err := database.WithSpaceLock(ctx, cand.SpaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		var currentVersion int64
		err := tx.QueryRow(ctx, `SELECT e.version FROM shelf.editions e
			JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
			WHERE e.space_id = $1 AND e.book_id = $2 AND e.id = $3 AND b.active FOR UPDATE OF e, b`,
			cand.SpaceID, cand.BookID, cand.EditionID).Scan(&currentVersion)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && currentVersion != cand.EditionVersion) {
			return nil
		}
		if err != nil {
			return err
		}
		var activeCount int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.chapters WHERE edition_id = $1 AND retired_at IS NULL`, cand.EditionID).Scan(&activeCount); err != nil {
			return err
		}
		if activeCount > 0 {
			return nil
		}
		if !allowClearStandalonePage {
			var hasStandalone bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (
				SELECT 1 FROM shelf.tracking
				WHERE space_id = $1 AND book_id = $2 AND edition_id = $3
				  AND page_chapter_id IS NULL AND current_page IS NOT NULL
			)`, cand.SpaceID, cand.BookID, cand.EditionID).Scan(&hasStandalone); err != nil {
				return err
			}
			if hasStandalone {
				return nil
			}
		} else {
			if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
				SET current_page = NULL, version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND edition_id = $3
				  AND page_chapter_id IS NULL AND current_page IS NOT NULL`,
				cand.SpaceID, cand.BookID, cand.EditionID); err != nil {
				return err
			}
		}

		titles := make([]string, len(safeChapters))
		startPages := make([]*int, len(safeChapters))
		endPages := make([]*int, len(safeChapters))
		for i, ch := range safeChapters {
			titles[i] = ch.Title
			startPages[i] = ch.StartPage
			endPages[i] = ch.EndPage
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (edition_id, title, position, start_page, end_page)
			SELECT $1, title, position - 1, start_page, end_page
			FROM unnest($2::text[], $3::integer[], $4::integer[]) WITH ORDINALITY AS val(title, start_page, end_page, position)`,
			cand.EditionID, titles, startPages, endPages); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.editions SET toc_source = 'ol', version = version + 1 WHERE id = $1`, cand.EditionID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.books SET version = version + 1 WHERE space_id = $1 AND id = $2`, cand.SpaceID, cand.BookID); err != nil {
			return err
		}
		if err := db.BumpRevision(ctx, tx, cand.SpaceID); err != nil {
			return err
		}
		applied = true
		return nil
	})
	return applied, err
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func processCandidates(
	ctx context.Context,
	candidates []editionCandidate,
	suggester chapterSuggester,
	opts options,
	applyFn func(context.Context, editionCandidate, []providers.Chapter) (bool, error),
) (summaryReport, error) {
	report := summaryReport{
		DryRun:       opts.dryRun,
		BySource:     make(map[string]int),
		ByMatchLevel: make(map[string]int),
		Items:        make([]itemReport, 0, len(candidates)),
	}

	for i, cand := range candidates {
		if ctx.Err() != nil {
			return report, ctx.Err()
		}
		if opts.reviewed != nil {
			if _, ok := opts.reviewed[cand.EditionID]; !ok {
				continue
			}
		}
		if i > 0 && opts.delay > 0 {
			timer := time.NewTimer(opts.delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return report, ctx.Err()
			case <-timer.C:
			}
		}

		report.Scanned++
		item := itemReport{
			SpaceID:   cand.SpaceID,
			BookID:    cand.BookID,
			EditionID: cand.EditionID,
			Title:     cand.Title,
			Author:    cand.Author,
			ISBN13:    cand.ISBN13,
		}

		if cand.HasStandalonePage && !opts.allowClearStandalonePage {
			report.SkippedPageTracked++
			item.Outcome = "skipped_page_tracked"
			report.Items = append(report.Items, item)
			continue
		}

		suggestion := suggester.SuggestChapters(ctx, providers.ChapterQuery{
			Title:       cand.Title,
			Author:      cand.Author,
			ISBN13:      deref(cand.ISBN13),
			OLWorkID:    deref(cand.OLWorkID),
			OLEditionID: deref(cand.OLEditionID),
		})
		sanitized := sanitizeChaptersForEdition(suggestion.Chapters, cand.Pages)
		if len(sanitized) == 0 {
			report.NoData++
			item.Outcome = "no_data"
			report.Items = append(report.Items, item)
			continue
		}

		report.Matched++
		item.Source = suggestion.Source
		item.MatchLevel = suggestion.MatchLevel
		item.ChapterCount = len(sanitized)
		item.Chapters = sanitized
		item.Version = cand.EditionVersion
		if suggestion.Source != nil {
			report.BySource[*suggestion.Source]++
		}
		if suggestion.MatchLevel != nil {
			report.ByMatchLevel[*suggestion.MatchLevel]++
		}

		if opts.dryRun {
			item.Outcome = "would_apply"
			report.Items = append(report.Items, item)
			continue
		}

		if opts.reviewed != nil {
			want := opts.reviewed[item.EditionID]
			item.Outcome = "would_apply"
			if !reflect.DeepEqual(item, want) {
				return report, fmt.Errorf("edition %s changed since review", item.EditionID)
			}
		}
		applied, err := applyFn(ctx, cand, sanitized)
		if err != nil {
			return report, err
		}
		if applied {
			report.Applied++
			item.Outcome = "applied"
		} else {
			report.SkippedConcurrent++
			item.Outcome = "skipped_concurrent"
		}
		report.Items = append(report.Items, item)
	}

	return report, nil
}

func writeReport(w io.Writer, report summaryReport, asJSON bool) error {
	if asJSON {
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		return enc.Encode(report)
	}
	mode := "DRY RUN"
	if !report.DryRun {
		mode = "APPLIED"
	}
	fmt.Fprintf(w, "ToC Backfill (%s): scanned=%d matched=%d applied=%d no_data=%d skipped_page_tracked=%d skipped_concurrent=%d\n",
		mode, report.Scanned, report.Matched, report.Applied, report.NoData, report.SkippedPageTracked, report.SkippedConcurrent)
	for _, item := range report.Items {
		src := "-"
		if item.Source != nil {
			src = *item.Source
		}
		lvl := "-"
		if item.MatchLevel != nil {
			lvl = *item.MatchLevel
		}
		fmt.Fprintf(w, "  [%s] %s — %s (chapters=%d source=%s match=%s)\n",
			item.Outcome, item.Title, item.Author, item.ChapterCount, src, lvl)
	}
	return nil
}
