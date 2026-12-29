package books

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Cover struct {
	ID        uuid.UUID `json:"id"`
	PublicURL string    `json:"public_url"`
}

type Card struct {
	OpenID        *string           `json:"open_id,omitempty"`
	ShelfPosition *int              `json:"shelf_position,omitempty"`
	ShelfSection  *int              `json:"shelf_section,omitempty"`
	ShelfBayID    *string           `json:"shelf_bay_id,omitempty"`
	BookSize      *string           `json:"book_size,omitempty"`
	ShelfRowID    *string           `json:"shelf_row_id,omitempty"`
	ID            uuid.UUID         `json:"id"`
	Title         string            `json:"title"`
	Author        string            `json:"author"`
	Cover         *Cover            `json:"cover"`
	Version       string            `json:"version"`
	Readers       []progress.Reader `json:"readers"`
	HasChapters   *bool             `json:"has_chapters,omitempty"`
	Tags          []string          `json:"tags"`
	SeriesName    *string           `json:"series_name"`
	SeriesNumber  *float64          `json:"series_number"`
}

type Book struct {
	Card
	Description *string          `json:"description"`
	OLWorkID    *string          `json:"ol_work_id"`
	Editions    []EditionSummary `json:"editions"`
}

type EditionSummary struct {
	ID          uuid.UUID `json:"id"`
	Label       string    `json:"label"`
	ISBN        *string   `json:"isbn13"`
	OLEditionID *string   `json:"ol_edition_id"`
	Pages       *int      `json:"pages"`
	TOCSource   string    `json:"toc_source"`
	Version     string    `json:"version"`
	Total       int       `json:"total"`
}

type Chapter struct {
	ID        uuid.UUID `json:"id"`
	Title     string    `json:"title"`
	Position  int       `json:"position"`
	StartPage *int      `json:"start_page,omitempty"`
	EndPage   *int      `json:"end_page,omitempty"`
}

type Edition struct {
	EditionSummary
	Chapters []Chapter `json:"chapters"`
}

type Snapshot struct {
	Revision   string  `json:"revision"`
	Books      []Card  `json:"books"`
	NextCursor *string `json:"next_cursor,omitempty"`
}

const (
	defaultShelfLimit = 500
	maxShelfLimit     = 500
)

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/shelf", r.shelf)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/shelf/labels", r.listShelfLabels)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/shelf/labels", r.saveShelfLabel)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/shelf", r.arrange)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/export", r.exportCatalog)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books", r.list)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books", r.create)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/import", r.importBooks)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/trash", r.trash)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/trash", r.emptyTrash)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/trash/{bookId}", r.permanentlyDelete)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/books/{bookId}", r.update)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/delete", r.delete)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/purge", r.purge)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/restore", r.restore)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/editions", r.createEdition)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}", r.updateEdition)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}", r.deleteEdition)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters", r.replaceChapters)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters", r.createChapter)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}", r.updateChapter)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}", r.deleteChapter)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}", r.get)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}", r.getEdition)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/collections", r.listCollections)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/collections", r.createCollection)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/collections/{collectionId}", r.updateCollection)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/collections/{collectionId}", r.deleteCollection)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/collections/{collectionId}/books/{bookId}", r.addBookToCollection)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/collections/{collectionId}/books/{bookId}", r.removeBookFromCollection)
}

const cardColumns = "b.id, b.title, b.author, b.version::text, c.id, c.public_url, b.tags, b.series_name, b.series_number::double precision, b.shelf_bay_id, b.shelf_row_id, b.book_size, b.shelf_position, b.shelf_section, b.open_id"
const coverJoin = " LEFT JOIN shelf.covers c ON (c.space_id, c.id) = (b.space_id, b.cover_id)"
const hasChaptersExpr = `EXISTS (
	SELECT 1 FROM shelf.editions e
	JOIN shelf.chapters ch ON ch.edition_id = e.id AND ch.retired_at IS NULL
	WHERE e.space_id = b.space_id AND e.book_id = b.id
)`

func scanCard(row pgx.Row, card *Card, extra ...any) error {
	var id *uuid.UUID
	var publicURL *string
	err := row.Scan(append([]any{&card.ID, &card.Title, &card.Author, &card.Version, &id, &publicURL, &card.Tags, &card.SeriesName, &card.SeriesNumber, &card.ShelfBayID, &card.ShelfRowID, &card.BookSize, &card.ShelfPosition, &card.ShelfSection, &card.OpenID}, extra...)...)
	if err != nil {
		return err
	}
	if id != nil {
		card.Cover = &Cover{ID: *id, PublicURL: *publicURL}
	} else if card.OpenID != nil && strings.HasPrefix(*card.OpenID, "open-") {
		if art := midnightCover(*card.OpenID); art != "" {
			card.Cover = &Cover{ID: card.ID, PublicURL: art}
		}
	}
	if card.Tags == nil {
		card.Tags = []string{}
	}
	card.Readers = []progress.Reader{}
	return nil
}

func (e *EditionSummary) scanTargets() []any {
	return []any{&e.ID, &e.Label, &e.ISBN, &e.OLEditionID, &e.Pages, &e.TOCSource, &e.Version, &e.Total}
}

const editionColumns = `e.id, e.label, e.isbn13, e.ol_edition_id, e.pages, e.toc_source, e.version::text,
	(SELECT count(*) FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL)`

func loadBook(ctx context.Context, q db.Queryer, spaceID, bookID uuid.UUID, active bool) (Book, error) {
	var book Book
	err := scanCard(q.QueryRow(ctx, "SELECT "+cardColumns+", b.description, b.ol_work_id FROM shelf.books b"+coverJoin+
		" WHERE b.space_id = $1 AND b.id = $2 AND b.active = $3", spaceID, bookID, active),
		&book.Card, &book.Description, &book.OLWorkID)
	if err != nil {
		return book, err
	}
	rows, err := q.Query(ctx, "SELECT "+editionColumns+` FROM shelf.editions e
		WHERE e.space_id = $1 AND e.book_id = $2 ORDER BY e.created_at, e.id`, spaceID, bookID)
	if err != nil {
		return book, err
	}
	book.Editions, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (EditionSummary, error) {
		var edition EditionSummary
		err := row.Scan(edition.scanTargets()...)
		return edition, err
	})
	if err != nil || !active {
		return book, err
	}
	readers, err := progress.ListReaders(ctx, q, spaceID, &bookID)
	if list := readers[bookID]; list != nil {
		book.Readers = list
	}
	return book, err
}

func (r routes) shelf(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	scope := httpx.CursorScope("shelf", spaceID)
	var result Snapshot
	var tag string
	var unchanged bool
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		limit, after, hasLimit, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, defaultShelfLimit, maxShelfLimit, scope)
		if err != nil {
			return err
		}
		var afterAt *time.Time
		afterID := uuid.Nil
		if hasCursor {
			parsedID, ok := httpx.ParseUUID(after.ID)
			if !ok {
				return httpx.Invalid("cursor")
			}
			at := after.At
			afterAt = &at
			afterID = parsedID
		}
		if err := tx.QueryRow(ctx, "SELECT revision::text FROM shelf.spaces WHERE id = $1", spaceID).
			Scan(&result.Revision); err != nil {
			return err
		}
		tag = `W/"v1:` + spaceID.String() + ":" + url.QueryEscape(sub) + ":" + result.Revision
		if hasLimit || hasCursor {
			cursorKey := ""
			if hasCursor {
				cursorKey = after.At.Format(time.RFC3339Nano) + ":" + after.ID
			}
			tag += ":" + strconv.Itoa(limit) + ":" + httpx.CursorScope(cursorKey)
		}
		tag += `"`
		unchanged = matchesETag(req.Header.Values("If-None-Match"), tag)
		if unchanged {
			return nil
		}
		rows, err := tx.Query(ctx, "SELECT "+cardColumns+", "+hasChaptersExpr+", b.created_at FROM shelf.books b"+coverJoin+`
			WHERE b.space_id = $1 AND b.active
				AND ($2::timestamptz IS NULL OR (b.created_at, b.id) > ($2, $3))
			ORDER BY b.created_at, b.id
			LIMIT $4`, spaceID, afterAt, afterID, limit+1)
		if err != nil {
			return err
		}
		type shelfRow struct {
			card      Card
			createdAt time.Time
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (shelfRow, error) {
			var entry shelfRow
			var hasChapters bool
			err := scanCard(row, &entry.card, &hasChapters, &entry.createdAt)
			entry.card.HasChapters = &hasChapters
			entry.createdAt = entry.createdAt.UTC()
			return entry, err
		})
		if err != nil {
			return err
		}
		if len(collected) > limit {
			collected = collected[:limit]
			last := collected[len(collected)-1]
			next := httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.createdAt,
				ID:    last.card.ID.String(),
			})
			result.NextCursor = &next
		}
		result.Books = make([]Card, len(collected))
		ids := make([]uuid.UUID, len(collected))
		for i, entry := range collected {
			result.Books[i] = entry.card
			ids[i] = entry.card.ID
		}
		if len(ids) == 0 {
			return nil
		}
		readers, err := progress.ListReadersForBooks(ctx, tx, spaceID, ids)
		for i := range result.Books {
			if list := readers[result.Books[i].ID]; list != nil {
				result.Books[i].Readers = list
			}
		}
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.Header().Set("ETag", tag)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Authorization")
	if unchanged {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func matchesETag(headers []string, tag string) bool {
	condition := strings.TrimSpace(strings.Join(headers, ","))
	if condition == "*" {
		return true
	}
	wanted := strings.TrimPrefix(tag, "W/")
	match := false
	for condition != "" {
		condition = strings.TrimPrefix(strings.TrimSpace(condition), "W/")
		if !strings.HasPrefix(condition, `"`) {
			return false
		}
		opaque, rest, ok := strings.Cut(condition[1:], `"`)
		if !ok {
			return false
		}
		match = match || `"`+opaque+`"` == wanted
		rest = strings.TrimSpace(rest)
		if rest == "" {
			return match
		}
		condition, ok = strings.CutPrefix(rest, ",")
		if !ok {
			return false
		}
	}
	return false
}

func (r routes) get(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var book Book
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		book, err = loadBook(ctx, tx, spaceID, bookID, true)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, book)
}

func (r routes) getEdition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	editionID, err := httpx.PathUUID(req, "editionId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var edition Edition
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		edition, err = loadEdition(ctx, tx, spaceID, bookID, editionID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, edition)
}

func loadEdition(ctx context.Context, q db.Queryer, spaceID, bookID, editionID uuid.UUID) (Edition, error) {
	var edition Edition
	err := q.QueryRow(ctx, "SELECT "+editionColumns+` FROM shelf.editions e
		WHERE e.space_id = $1 AND e.book_id = $2 AND e.id = $3 AND e.book_active`, spaceID, bookID, editionID).
		Scan(edition.scanTargets()...)
	if err != nil {
		return edition, err
	}
	rows, err := q.Query(ctx, `SELECT id, title, position, start_page, end_page FROM shelf.chapters
		WHERE edition_id = $1 AND retired_at IS NULL ORDER BY position`, editionID)
	if err != nil {
		return edition, err
	}
	edition.Chapters, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Chapter, error) {
		var chapter Chapter
		err := row.Scan(&chapter.ID, &chapter.Title, &chapter.Position, &chapter.StartPage, &chapter.EndPage)
		return chapter, err
	})
	return edition, err
}
