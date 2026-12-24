package books

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type page[T any] struct {
	Items []T     `json:"items"`
	Next  *string `json:"next_cursor"`
}

type trashPage struct {
	Items      []deletedCard `json:"items"`
	Next       *string       `json:"next_cursor"`
	TotalCount int           `json:"total_count"`
	Revision   string        `json:"revision"`
}

type deletedCard struct {
	Card
	At time.Time `json:"deleted_at"`
	By string    `json:"deleted_by"`
}

type cursor struct {
	Scope string    `json:"scope"`
	At    time.Time `json:"at"`
	ID    uuid.UUID `json:"id"`
}

func readPageParams(raw string, spaceID uuid.UUID, trash bool) (limit int, query string, after cursor, err error) {
	values, parseErr := url.ParseQuery(raw)
	if parseErr != nil {
		return 0, "", after, httpx.Malformed
	}
	limit = 40
	if values.Has("limit") {
		limit, err = strconv.Atoi(values.Get("limit"))
		if err != nil || limit < 1 || limit > 100 || len(values["limit"]) != 1 {
			return 0, "", after, httpx.Invalid("limit")
		}
	}
	if values.Has("q") {
		query = identityKey(values.Get("q"))
		if len(values["q"]) != 1 || !httpx.ValidText(values.Get("q"), 200) {
			return 0, "", after, httpx.Invalid("q")
		}
		// Preserve punctuation-only searches without treating an empty
		// normalized key as an unfiltered query.
		if query == "" {
			query = strings.TrimSpace(values.Get("q"))
		}
	}
	after.Scope = digest("page", spaceID, trash, query)
	if values.Has("cursor") {
		wire := values.Get("cursor")
		if len(values["cursor"]) != 1 || len(wire) > 512 {
			return 0, "", after, httpx.Invalid("cursor")
		}
		raw, err := base64.RawURLEncoding.Strict().DecodeString(wire)
		var parsed cursor
		if err != nil || json.Unmarshal(raw, &parsed) != nil || parsed.Scope != after.Scope ||
			parsed.ID == uuid.Nil || parsed.At.IsZero() {
			return 0, "", after, httpx.Invalid("cursor")
		}
		after = parsed
	}
	return limit, query, after, nil
}

func (r routes) list(w http.ResponseWriter, req *http.Request)  { r.listPage(w, req, false) }
func (r routes) trash(w http.ResponseWriter, req *http.Request) { r.listPage(w, req, true) }

type pageRow struct {
	deletedCard
	cursor
}

func (r routes) listPage(w http.ResponseWriter, req *http.Request, trash bool) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var rows []pageRow
	var next *string
	var totalCount int
	var revision string
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		limit, query, after, err := readPageParams(req.URL.RawQuery, id, trash)
		if err != nil {
			return err
		}
		if trash {
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.books WHERE space_id=$1 AND NOT active`, id).Scan(&totalCount); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT revision::text FROM shelf.spaces WHERE id=$1`, id).Scan(&revision); err != nil {
				return err
			}
		}
		rows, err = queryPage(ctx, tx, id, trash, query, limit+1, after)
		if err != nil {
			return err
		}
		if len(rows) > limit {
			rows = rows[:limit]
			value, _ := json.Marshal(rows[len(rows)-1].cursor)
			encoded := base64.RawURLEncoding.EncodeToString(value)
			next = &encoded
		}
		if trash || len(rows) == 0 {
			return nil
		}
		ids := make([]uuid.UUID, len(rows))
		for i := range rows {
			ids[i] = rows[i].Card.ID
		}
		readers, err := progress.ListReadersForBooks(ctx, tx, id, ids)
		if err != nil {
			return err
		}
		for i := range rows {
			if list := readers[rows[i].Card.ID]; list != nil {
				rows[i].Readers = list
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if trash {
		items := make([]deletedCard, len(rows))
		for i, row := range rows {
			items[i] = row.deletedCard
		}
		httpx.JSON(w, http.StatusOK, trashPage{Items: items, Next: next, TotalCount: totalCount, Revision: revision})
		return
	}
	items := make([]Card, len(rows))
	for i, row := range rows {
		items[i] = row.Card
	}
	httpx.JSON(w, http.StatusOK, page[Card]{items, next})
}

func queryPage(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, trash bool, query string, limit int, after cursor) ([]pageRow, error) {
	var at *time.Time
	if !after.At.IsZero() {
		at = &after.At
	}
	sql := "SELECT " + cardColumns + ", b.created_at, '' FROM shelf.books b" + coverJoin + `
		WHERE b.space_id=$1 AND b.active AND ($2::timestamptz IS NULL OR (b.created_at,b.id)>($2,$3))
		AND ($5='' OR strpos(b.norm_title,$5)>0 OR strpos(b.norm_author,$5)>0
			OR strpos(lower(b.title),$5)>0 OR strpos(lower(b.author),$5)>0)
		ORDER BY b.created_at,b.id LIMIT $4`
	if trash {
		sql = "SELECT " + cardColumns + ", b.deleted_at, b.deleted_by FROM shelf.books b" + coverJoin + `
			WHERE b.space_id=$1 AND NOT b.active AND ($2::timestamptz IS NULL OR (b.deleted_at,b.id)<($2,$3))
			AND ($5='' OR strpos(b.norm_title,$5)>0 OR strpos(b.norm_author,$5)>0
				OR strpos(lower(b.title),$5)>0 OR strpos(lower(b.author),$5)>0)
			ORDER BY b.deleted_at DESC,b.id DESC LIMIT $4`
	}
	args := []any{spaceID, at, after.ID, limit, query}
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (pageRow, error) {
		var entry pageRow
		err := scanCard(row, &entry.Card, &entry.cursor.At, &entry.By)
		entry.deletedCard.At = entry.cursor.At.UTC()
		entry.cursor = cursor{Scope: after.Scope, At: entry.deletedCard.At, ID: entry.Card.ID}
		return entry, err
	})
}
