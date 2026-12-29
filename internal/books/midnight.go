package books

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"strconv"
	"strings"
	"sync"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/public"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// MidnightID is the stable identity used by bookId() and the streaming proxy.
func MidnightID(streamURL string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(streamURL))
	var b uint32 = 5381
	for i := 0; i < len(streamURL); i++ {
		b = b*33 ^ uint32(streamURL[i])
	}
	return "open-" + strconv.FormatUint(uint64(h.Sum32()), 36) + "-" + strconv.FormatUint(uint64(b), 36)
}

type midnightEdition struct {
	Title, Author, Subject, Description, Publisher, License, SourceURL, StreamURL, CoverURL, Format, ISBN string
	CoverCorsDirect                                                                                       *bool
	Pages                                                                                                 *int
	Chapters                                                                                              []struct {
		Title string
		Page  *int
	}
}

var packagedMidnight = sync.OnceValues(func() (map[string]midnightEdition, error) {
	var editions []midnightEdition
	if err := json.Unmarshal(public.MidnightShelf, &editions); err != nil {
		return nil, err
	}
	byID := make(map[string]midnightEdition, len(editions))
	for _, e := range editions {
		byID[MidnightID(e.StreamURL)] = e
	}
	return byID, nil
})

// Use the public artwork as a display fallback. There is no uploaded blob,
// uploader or private cover record to copy or retire on deletion.
func midnightCover(id string) string {
	bundled, _ := packagedMidnight()
	e, ok := bundled[id]
	if !ok {
		return ""
	}
	if e.CoverCorsDirect != nil && !*e.CoverCorsDirect && !strings.HasPrefix(e.CoverURL, "/") {
		return "/api/v1/public/library/cover/" + id
	}
	return e.CoverURL
}

func lookupMidnight(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, id string) (midnightEdition, error) {
	var enabled bool
	var data []byte
	err := tx.QueryRow(ctx, `SELECT p.public_spaces_enabled AND coalesce(s.community->>'public','false')='false'
 AND (l.slug IS NULL OR l.visibility='public'), l.catalog
 FROM shelf.spaces s CROSS JOIN shelf.platform_settings p
 LEFT JOIN shelf.public_libraries l ON l.slug='midnight-shelf' WHERE s.id=$1 AND p.id`, spaceID).Scan(&enabled, &data)
	if err != nil {
		return midnightEdition{}, err
	}
	if !enabled {
		return midnightEdition{}, httpx.Forbidden
	}
	if data == nil {
		bundled, err := packagedMidnight()
		if err != nil {
			return midnightEdition{}, err
		}
		if e, ok := bundled[id]; ok {
			return e, nil
		}
	} else {
		var editions []midnightEdition
		if err := json.Unmarshal(data, &editions); err != nil {
			return midnightEdition{}, err
		}
		for _, e := range editions {
			if MidnightID(e.StreamURL) == id {
				return e, nil
			}
		}
	}
	return midnightEdition{}, httpx.Invalid("open_books")
}

func (e midnightEdition) draft() (bookDraft, error) {
	publisher := strings.TrimSpace(e.Publisher)
	if publisher == "" {
		publisher = "Midnight Shelf"
	}
	description := strings.TrimSpace(e.Description + "\n\n" + publisher + " · " + e.License + "\n" + e.SourceURL)
	tags := []string{e.Subject}
	b := bookDraft{Title: e.Title, Author: e.Author,
		Description: nullable[string]{true, &description}, OLWorkID: nullable[string]{present: true}, CoverID: nullable[string]{present: true},
		Tags:    nullable[[]string]{true, &tags},
		Edition: editionDraft{Label: publisher, TOCSource: "manual", ISBN: nullable[string]{present: true}, OLEditionID: nullable[string]{present: true}, Pages: nullable[int]{present: true}, Chapters: []chapterDraft{}},
	}
	if isbn := strings.TrimSpace(e.ISBN); isbn != "" && canonicalISBN(&isbn) {
		b.Edition.ISBN.value = &isbn
	}
	if err := b.validateMetadata(); err != nil {
		return b, err
	}
	// EPUB and XHTML page spans are computed by Folio at reading time.
	if e.Format == "pdf" {
		b.Edition.Pages.value = e.Pages
	}
	for _, c := range e.Chapters {
		ch := chapterDraft{Title: c.Title}
		if e.Format == "pdf" && validateChapterPages(c.Page, nil, e.Pages) {
			ch.StartPage.value = c.Page
		}
		b.Edition.Chapters = append(b.Edition.Chapters, ch)
	}
	// A chapter anchor lets a reader save a page even when no length or
	// chapter list was published. Never invent page counts.
	if len(b.Edition.Chapters) == 0 && b.Edition.Pages.value == nil {
		b.Edition.Chapters = append(b.Edition.Chapters, chapterDraft{Title: e.Title})
	}
	return b, b.Edition.validate("edition.")
}

// ForkMidnight runs under the target space lock after the AddBooks check.
// Only metadata comes from the catalog. All reading state belongs to new IDs.
func ForkMidnight(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, sub, id string) error {
	e, err := lookupMidnight(ctx, tx, spaceID, id)
	if err != nil {
		return err
	}
	b, err := e.draft()
	if err != nil {
		return err
	}
	var bookID uuid.UUID
	err = tx.QueryRow(ctx, `INSERT INTO shelf.books (space_id,title,author,norm_title,norm_author,description,created_by,open_id,tags)
 SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9
 WHERE NOT EXISTS(SELECT FROM shelf.books WHERE space_id=$1 AND active AND
 ((norm_title=$4 AND norm_author=$5) OR (lower(title)=lower($2) AND lower(author)=lower($3))))
 AND NOT EXISTS(SELECT FROM shelf.editions WHERE space_id=$1 AND book_active AND isbn13=$10)
 ON CONFLICT DO NOTHING RETURNING id`, spaceID, b.Title, b.Author, b.normTitle, b.normAuthor, b.Description.value, sub, id, *b.Tags.value, b.Edition.ISBN.value).Scan(&bookID)
	if errors.Is(err, pgx.ErrNoRows) {
		return &httpx.Error{Status: 409, Code: "duplicate_book", Message: "This book is already on the shelf."}
	}
	if err != nil {
		return err
	}
	return insertEdition(ctx, tx, spaceID, bookID, uuid.New(), b.Edition)
}
