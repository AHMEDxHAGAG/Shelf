package books

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

type nullable[T any] struct {
	present bool
	value   *T
}

func (n *nullable[T]) UnmarshalJSON(data []byte) error {
	n.present = true
	return json.Unmarshal(data, &n.value)
}

type chapterDraft struct {
	Title     string        `json:"title"`
	StartPage nullable[int] `json:"start_page"`
	EndPage   nullable[int] `json:"end_page"`
}

func validateChapterPages(startPage, endPage, editionPages *int) bool {
	if startPage != nil && (*startPage < 1 || *startPage > 100000) {
		return false
	}
	if endPage != nil && (*endPage < 1 || *endPage > 100000) {
		return false
	}
	if startPage != nil && endPage != nil && *endPage < *startPage {
		return false
	}
	if editionPages != nil {
		if startPage != nil && *startPage > *editionPages {
			return false
		}
		if endPage != nil && *endPage > *editionPages {
			return false
		}
	}
	return true
}

type editionDraft struct {
	Label       string           `json:"label"`
	ISBN        nullable[string] `json:"isbn13"`
	OLEditionID nullable[string] `json:"ol_edition_id"`
	Pages       nullable[int]    `json:"pages"`
	TOCSource   string           `json:"toc_source"`
	Chapters    []chapterDraft   `json:"chapters"`
}

type decision struct {
	Distinct       bool   `json:"confirm_distinct"`
	NewAfterDelete bool   `json:"create_new_after_delete"`
	Digest         string `json:"digest"`
}

var validShelfBay = regexp.MustCompile(`^((rear|upper_r1)_bay_[1-8]|west_bay_[1-4])$`)
var validShelfRow = regexp.MustCompile(`_r[0-4]$`)

type bookDraft struct {
	ShelfBayID   *string            `json:"shelf_bay_id,omitempty"`
	BookSize     *string            `json:"book_size,omitempty"`
	ShelfRowID   *string            `json:"shelf_row_id,omitempty"`
	Title        string             `json:"title"`
	Author       string             `json:"author"`
	Description  nullable[string]   `json:"description"`
	OLWorkID     nullable[string]   `json:"ol_work_id"`
	CoverID      nullable[string]   `json:"cover_id"`
	Tags         nullable[[]string] `json:"-"`
	SeriesName   nullable[string]   `json:"-"`
	SeriesNumber nullable[float64]  `json:"-"`
	Edition      editionDraft       `json:"edition"`
	Decision     *decision          `json:"decision,omitempty"`
	normTitle    string
	normAuthor   string
	coverID      *uuid.UUID
}

func identityKey(value string) string {
	folded := norm.NFKC.String(cases.Fold().String(norm.NFKC.String(value)))
	return strings.Join(strings.FieldsFunc(folded, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r)
	}), " ")
}

var (
	workPattern    = regexp.MustCompile(`^OL[0-9]+W$`)
	editionPattern = regexp.MustCompile(`^OL[0-9]+M$`)
	isbn10Pattern  = regexp.MustCompile(`^[0-9]{9}[0-9X]$`)
	isbn13Pattern  = regexp.MustCompile(`^97[89][0-9]{10}$`)
)

func canonicalOL(value *string, pathPrefix string, pattern *regexp.Regexp) bool {
	if value == nil {
		return true
	}
	canonical := strings.ToUpper(strings.TrimPrefix(*value, pathPrefix))
	if !pattern.MatchString(canonical) {
		return false
	}
	*value = canonical
	return true
}

func canonicalISBN(value *string) bool {
	if value == nil {
		return true
	}
	isbn := strings.ToUpper(strings.NewReplacer(" ", "", "-", "").Replace(*value))
	if isbn10Pattern.MatchString(isbn) {
		sum := 0
		for i := 0; i < 9; i++ {
			sum += (10 - i) * int(isbn[i]-'0')
		}
		digit := int(isbn[9] - '0')
		if isbn[9] == 'X' {
			digit = 10
		}
		if (sum+digit)%11 != 0 {
			return false
		}
		isbn = "978" + isbn[:9]
		isbn += string(rune('0' + isbn13Digit(isbn)))
	} else if !isbn13Pattern.MatchString(isbn) || isbn13Digit(isbn[:12]) != int(isbn[12]-'0') {
		return false
	}
	if strings.Trim(*value, " -") != *value {
		return false
	}
	*value = isbn
	return true
}

func isbn13Digit(first12 string) int {
	sum := 0
	for i := 0; i < 12; i++ {
		sum += int(first12[i]-'0') * (1 + 2*(i%2))
	}
	return (10 - sum%10) % 10
}

func (b *bookDraft) validateMetadata() error {
	var fields []string
	if b.BookSize != nil {
		switch *b.BookSize {
		case "pocket", "standard", "large", "landscape":
		default:
			fields = append(fields, "book_size")
		}
	}
	if b.ShelfBayID != nil && !validShelfBay.MatchString(*b.ShelfBayID) {
		fields = append(fields, "shelf_bay_id")
	}
	if b.ShelfRowID != nil && (b.ShelfBayID == nil || !validShelfRow.MatchString(*b.ShelfRowID) ||
		validShelfRow.ReplaceAllString(*b.ShelfRowID, "") != *b.ShelfBayID) {
		fields = append(fields, "shelf_row_id")
	}
	b.normTitle, b.normAuthor = identityKey(b.Title), identityKey(b.Author)
	if !httpx.ValidText(b.Title, 300) || !httpx.ValidText(b.normTitle, 300) {
		fields = append(fields, "title")
	}
	if !httpx.ValidText(b.Author, 300) || !httpx.ValidText(b.normAuthor, 300) {
		fields = append(fields, "author")
	}
	if !b.Description.present || b.Description.value != nil &&
		(utf8.RuneCountInString(*b.Description.value) > 10000 || strings.ContainsRune(*b.Description.value, 0)) {
		fields = append(fields, "description")
	}
	if !b.OLWorkID.present || !canonicalOL(b.OLWorkID.value, "/works/", workPattern) {
		fields = append(fields, "ol_work_id")
	}
	if !b.CoverID.present {
		fields = append(fields, "cover_id")
	} else if b.CoverID.value != nil {
		id, ok := httpx.ParseUUID(*b.CoverID.value)
		if ok {
			b.coverID = &id
		} else {
			fields = append(fields, "cover_id")
		}
	}
	if b.Tags.present {
		if b.Tags.value == nil {
			fields = append(fields, "tags")
		} else if normalized, ok := normalizeTags(*b.Tags.value); ok {
			b.Tags.value = &normalized
		} else {
			fields = append(fields, "tags")
		}
	}
	if b.SeriesName.present {
		b.SeriesName.value = normalizeOptionalText(b.SeriesName.value)
		if !validSeriesName(b.SeriesName.value) {
			fields = append(fields, "series_name")
		}
	}
	if b.SeriesNumber.present && !validSeriesNumber(b.SeriesNumber.value) {
		fields = append(fields, "series_number")
	}
	if b.Decision != nil && !b.Decision.valid() {
		fields = append(fields, "decision")
	}
	if len(fields) > 0 {
		return httpx.Invalid(fields...)
	}
	return nil
}

func (d decision) valid() bool {
	return d.Digest != "" && !(d.Distinct && d.NewAfterDelete)
}

func validTOCSource(source string) bool {
	return source == "manual" || source == "paste" || source == "ol"
}

func (e *editionDraft) validate(prefix string) error {
	var fields []string
	if !httpx.ValidText(e.Label, 200) {
		fields = append(fields, prefix+"label")
	}
	if !e.ISBN.present || !canonicalISBN(e.ISBN.value) {
		fields = append(fields, prefix+"isbn13")
	}
	if !e.OLEditionID.present || !canonicalOL(e.OLEditionID.value, "/books/", editionPattern) {
		fields = append(fields, prefix+"ol_edition_id")
	}
	if !e.Pages.present || e.Pages.value != nil && (*e.Pages.value < 1 || *e.Pages.value > 100000) {
		fields = append(fields, prefix+"pages")
	}
	if !validTOCSource(e.TOCSource) {
		fields = append(fields, prefix+"toc_source")
	}
	if e.Chapters == nil || len(e.Chapters) > 1000 {
		fields = append(fields, prefix+"chapters")
	} else {
		for i, chapter := range e.Chapters {
			if !httpx.ValidText(chapter.Title, 500) {
				fields = append(fields, fmt.Sprintf("%schapters[%d].title", prefix, i))
			}
			if !validateChapterPages(chapter.StartPage.value, chapter.EndPage.value, e.Pages.value) {
				fields = append(fields, fmt.Sprintf("%schapters[%d].pages", prefix, i))
			}
		}
	}
	if len(fields) > 0 {
		return httpx.Invalid(fields...)
	}
	return nil
}

func validateCover(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, id *uuid.UUID) error {
	if id == nil {
		return nil
	}
	var ready bool
	err := tx.QueryRow(ctx, `SELECT retiring_at IS NULL FROM shelf.covers
		WHERE space_id=$1 AND id=$2 FOR UPDATE`, spaceID, id).Scan(&ready)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && !ready {
		return httpx.Invalid("cover_id")
	}
	return err
}

func insertEdition(ctx context.Context, tx pgx.Tx, spaceID, bookID, editionID uuid.UUID, e editionDraft) error {
	_, err := tx.Exec(ctx, `INSERT INTO shelf.editions (id, space_id, book_id, label, isbn13, ol_edition_id, pages, toc_source)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, editionID, spaceID, bookID, strings.TrimSpace(e.Label),
		e.ISBN.value, e.OLEditionID.value, e.Pages.value, e.TOCSource)
	if err != nil || len(e.Chapters) == 0 {
		return err
	}
	titles := make([]string, len(e.Chapters))
	startPages := make([]*int, len(e.Chapters))
	endPages := make([]*int, len(e.Chapters))
	for i, chapter := range e.Chapters {
		titles[i] = strings.TrimSpace(chapter.Title)
		startPages[i] = chapter.StartPage.value
		endPages[i] = chapter.EndPage.value
	}
	_, err = tx.Exec(ctx, `INSERT INTO shelf.chapters (edition_id, title, position, start_page, end_page)
		SELECT $1, title, position - 1, start_page, end_page
		FROM unnest($2::text[], $3::integer[], $4::integer[]) WITH ORDINALITY AS list(title, start_page, end_page, position)`,
		editionID, titles, startPages, endPages)
	return err
}

func (r routes) create(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var draft bookDraft
	if err := httpx.DecodeJSON(w, req, &draft); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if err := draft.validateMetadata(); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if err := draft.Edition.validate("edition."); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var book Book
	id, editionID := uuid.New(), uuid.New()
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, member policy.Member) error {
		if err := validateCover(ctx, tx, spaceID, draft.coverID); err != nil {
			return err
		}
		distinct, err := checkMatches(ctx, tx, spaceID, member, draft.identity(), uuid.Nil, draft.Decision, true, false)
		if err != nil {
			return err
		}
		slot := uuid.Nil
		if distinct {
			slot = id
		}
		_, err = tx.Exec(ctx, `INSERT INTO shelf.books
			(id, space_id, title, author, norm_title, norm_author, description, ol_work_id, cover_id, distinct_slot, created_by, shelf_bay_id, shelf_row_id, book_size)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, id, spaceID, strings.TrimSpace(draft.Title),
			strings.TrimSpace(draft.Author), draft.normTitle, draft.normAuthor, draft.Description.value,
			draft.OLWorkID.value, draft.coverID, slot, auth.Subject(ctx), draft.ShelfBayID, draft.ShelfRowID, draft.BookSize)
		if err != nil {
			return err
		}
		if err := insertEdition(ctx, tx, spaceID, id, editionID, draft.Edition); err != nil {
			return err
		}
		if err := activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: auth.Subject(ctx),
			BookID:  &id,
			Kind:    activity.KindBookAdded,
		}); err != nil {
			return err
		}
		book, err = loadBook(ctx, tx, spaceID, id, true)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, book)
}
