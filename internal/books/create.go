package books

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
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
	Title string `json:"title"`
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

type bookDraft struct {
	Title       string           `json:"title"`
	Author      string           `json:"author"`
	Description nullable[string] `json:"description"`
	OLWorkID    nullable[string] `json:"ol_work_id"`
	CoverID     nullable[string] `json:"cover_id"`
	Edition     editionDraft     `json:"edition"`
	Decision    *decision        `json:"decision,omitempty"`
	normTitle   string
	normAuthor  string
	coverID     *uuid.UUID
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

func (b *bookDraft) validate() error {
	var fields []string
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
	e := &b.Edition
	if !httpx.ValidText(e.Label, 200) {
		fields = append(fields, "edition.label")
	}
	if !e.ISBN.present || !canonicalISBN(e.ISBN.value) {
		fields = append(fields, "edition.isbn13")
	}
	if !e.OLEditionID.present || !canonicalOL(e.OLEditionID.value, "/books/", editionPattern) {
		fields = append(fields, "edition.ol_edition_id")
	}
	if !e.Pages.present || e.Pages.value != nil && (*e.Pages.value < 1 || *e.Pages.value > 100000) {
		fields = append(fields, "edition.pages")
	}
	switch e.TOCSource {
	case "manual", "paste", "ol":
	default:
		fields = append(fields, "edition.toc_source")
	}
	if e.Chapters == nil || len(e.Chapters) > 1000 {
		fields = append(fields, "edition.chapters")
	} else {
		for i, chapter := range e.Chapters {
			if !httpx.ValidText(chapter.Title, 500) {
				fields = append(fields, fmt.Sprintf("edition.chapters[%d].title", i))
			}
		}
	}
	if b.Decision != nil && (b.Decision.Digest == "" || b.Decision.Distinct && b.Decision.NewAfterDelete) {
		fields = append(fields, "decision")
	}
	if len(fields) > 0 {
		return httpx.Invalid(fields...)
	}
	return nil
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
	if err := draft.validate(); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var book Book
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.Require(ctx, tx, spaceID, sub, policy.AddBooks)
		if err != nil {
			return err
		}
		if draft.coverID != nil {
			var exists int
			err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.covers
				WHERE space_id = $1 AND id = $2 AND retiring_at IS NULL`, spaceID, draft.coverID).Scan(&exists)
			if err != nil {
				return err
			}
		}
		id := uuid.New()
		distinct, err := checkMatches(ctx, tx, spaceID, member, draft)
		if err != nil {
			return err
		}
		slot := uuid.Nil
		if distinct {
			slot = id
		}
		_, err = tx.Exec(ctx, `INSERT INTO shelf.books
			(id, space_id, title, author, norm_title, norm_author, description, ol_work_id, cover_id, distinct_slot, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, id, spaceID, strings.TrimSpace(draft.Title),
			strings.TrimSpace(draft.Author), draft.normTitle, draft.normAuthor, draft.Description.value,
			draft.OLWorkID.value, draft.coverID, slot, sub)
		if err != nil {
			return err
		}
		editionID := uuid.New()
		e := draft.Edition
		_, err = tx.Exec(ctx, `INSERT INTO shelf.editions (id, space_id, book_id, label, isbn13, ol_edition_id, pages, toc_source)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, editionID, spaceID, id, strings.TrimSpace(e.Label),
			e.ISBN.value, e.OLEditionID.value, e.Pages.value, e.TOCSource)
		if err != nil {
			return err
		}
		if len(e.Chapters) > 0 {
			titles := make([]string, len(e.Chapters))
			for i, chapter := range e.Chapters {
				titles[i] = strings.TrimSpace(chapter.Title)
			}
			_, err = tx.Exec(ctx, `INSERT INTO shelf.chapters (edition_id, title, position)
				SELECT $1, title, position - 1 FROM unnest($2::text[]) WITH ORDINALITY AS list(title, position)`,
				editionID, titles)
			if err != nil {
				return err
			}
		}
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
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
