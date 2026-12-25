package books

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	maxTagsPerBook          = 25
	maxTagRunes             = 40
	maxSeriesNameRunes      = 200
	maxSeriesNumber         = 9999.99
	maxCollectionNameRunes  = 120
	maxCollectionDescRunes  = 1000
	maxCollectionsPerSpace  = 200
	collectionNameUniqueIdx = "collections_space_lower_name"
)

// Collection represents a named collection within a space.
type Collection struct {
	ID          uuid.UUID   `json:"id"`
	SpaceID     uuid.UUID   `json:"space_id"`
	Name        string      `json:"name"`
	Description *string     `json:"description"`
	Position    int         `json:"position"`
	BookCount   int         `json:"book_count"`
	BookIDs     []uuid.UUID `json:"book_ids"`
	CreatedAt   time.Time   `json:"created_at"`
	UpdatedAt   time.Time   `json:"updated_at"`
}

func normalizeTags(raw []string) ([]string, bool) {
	if len(raw) > maxTagsPerBook {
		return nil, false
	}
	out := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, entry := range raw {
		trimmed := strings.TrimSpace(entry)
		if !httpx.ValidText(trimmed, maxTagRunes) {
			return nil, false
		}
		key := strings.ToLower(trimmed)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out, true
}

func validSeriesName(value *string) bool {
	if value == nil {
		return true
	}
	return httpx.ValidText(*value, maxSeriesNameRunes)
}

func validSeriesNumber(value *float64) bool {
	if value == nil {
		return true
	}
	v := *value
	if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 || v > maxSeriesNumber {
		return false
	}
	return math.Abs(v*100-math.Round(v*100)) < 1e-6
}

func validOptionalDescription(value *string, maxRunes int) bool {
	if value == nil {
		return true
	}
	return utf8.ValidString(*value) && !strings.ContainsRune(*value, 0) && utf8.RuneCountInString(*value) <= maxRunes
}

func normalizeOptionalText(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func duplicateCollectionErr() *httpx.Error {
	return &httpx.Error{
		Status:  http.StatusConflict,
		Code:    "duplicate_collection",
		Message: "A collection with this name already exists in this space.",
	}
}

func isDuplicateCollectionName(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == collectionNameUniqueIdx
}

const collectionSelect = `SELECT c.id, c.space_id, c.name, c.description, c.position, c.created_at, c.updated_at,
	COALESCE(ARRAY(
		SELECT cb.book_id
		FROM shelf.collection_books cb
		JOIN shelf.books b ON b.id = cb.book_id AND b.space_id = c.space_id AND b.active
		WHERE cb.collection_id = c.id
		ORDER BY cb.added_at, cb.book_id
	), '{}'::uuid[])
	FROM shelf.collections c`

func scanCollection(row pgx.Row) (Collection, error) {
	var c Collection
	err := row.Scan(&c.ID, &c.SpaceID, &c.Name, &c.Description, &c.Position, &c.CreatedAt, &c.UpdatedAt, &c.BookIDs)
	if err != nil {
		return c, err
	}
	if c.BookIDs == nil {
		c.BookIDs = []uuid.UUID{}
	}
	c.BookCount = len(c.BookIDs)
	c.CreatedAt = c.CreatedAt.UTC()
	c.UpdatedAt = c.UpdatedAt.UTC()
	return c, nil
}

func loadCollection(ctx context.Context, q db.Queryer, spaceID, collectionID uuid.UUID) (Collection, error) {
	return scanCollection(q.QueryRow(ctx, collectionSelect+" WHERE c.space_id = $1 AND c.id = $2", spaceID, collectionID))
}

func collectionPath(req *http.Request) (uuid.UUID, uuid.UUID, error) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	collectionID, err := httpx.PathUUID(req, "collectionId")
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	return spaceID, collectionID, nil
}

func collectionBookPath(req *http.Request) (uuid.UUID, uuid.UUID, uuid.UUID, error) {
	spaceID, collectionID, err := collectionPath(req)
	if err != nil {
		return uuid.Nil, uuid.Nil, uuid.Nil, err
	}
	bookID, err := httpx.PathUUID(req, "bookId")
	if err != nil {
		return uuid.Nil, uuid.Nil, uuid.Nil, err
	}
	return spaceID, collectionID, bookID, nil
}

func (r routes) listCollections(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var items []Collection
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, collectionSelect+" WHERE c.space_id = $1 ORDER BY c.position, c.created_at, c.id", spaceID)
		if err != nil {
			return err
		}
		items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Collection, error) {
			return scanCollection(row)
		})
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	if items == nil {
		items = []Collection{}
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (r routes) createCollection(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Name        string           `json:"name"`
		Description nullable[string] `json:"description"`
		Position    *int             `json:"position"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	if !httpx.ValidText(input.Name, maxCollectionNameRunes) {
		invalid = append(invalid, "name")
	}
	if input.Description.present && !validOptionalDescription(input.Description.value, maxCollectionDescRunes) {
		invalid = append(invalid, "description")
	}
	if input.Position != nil && *input.Position < 0 {
		invalid = append(invalid, "position")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	name := strings.TrimSpace(input.Name)
	var description *string
	if input.Description.present {
		description = normalizeOptionalText(input.Description.value)
	}
	var created Collection
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var count int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM shelf.collections WHERE space_id = $1", spaceID).Scan(&count); err != nil {
			return err
		}
		if count >= maxCollectionsPerSpace {
			return &httpx.Error{
				Status:  http.StatusUnprocessableEntity,
				Code:    "invalid_input",
				Message: "This space has reached the maximum number of collections.",
			}
		}
		position := count
		if input.Position != nil {
			position = *input.Position
		}
		id := uuid.New()
		_, err := tx.Exec(ctx, `INSERT INTO shelf.collections (id, space_id, name, description, position)
			VALUES ($1, $2, $3, $4, $5)`, id, spaceID, name, description, position)
		if isDuplicateCollectionName(err) {
			return duplicateCollectionErr()
		}
		if err != nil {
			return err
		}
		created, err = loadCollection(ctx, tx, spaceID, id)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (r routes) updateCollection(w http.ResponseWriter, req *http.Request) {
	spaceID, collectionID, err := collectionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Name        nullable[string] `json:"name"`
		Description nullable[string] `json:"description"`
		Position    nullable[int]    `json:"position"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !input.Name.present && !input.Description.present && !input.Position.present {
		httpx.WriteError(w, req, httpx.Invalid("name", "description", "position"))
		return
	}
	var invalid []string
	if input.Name.present && (input.Name.value == nil || !httpx.ValidText(*input.Name.value, maxCollectionNameRunes)) {
		invalid = append(invalid, "name")
	}
	if input.Description.present && !validOptionalDescription(input.Description.value, maxCollectionDescRunes) {
		invalid = append(invalid, "description")
	}
	if input.Position.present && (input.Position.value == nil || *input.Position.value < 0) {
		invalid = append(invalid, "position")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	var updated Collection
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var name string
		var description *string
		var position int
		err := tx.QueryRow(ctx, `SELECT name, description, position
			FROM shelf.collections WHERE space_id = $1 AND id = $2 FOR UPDATE`, spaceID, collectionID).
			Scan(&name, &description, &position)
		if err != nil {
			return err
		}
		if input.Name.present {
			name = strings.TrimSpace(*input.Name.value)
		}
		if input.Description.present {
			description = normalizeOptionalText(input.Description.value)
		}
		if input.Position.present {
			position = *input.Position.value
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.collections
			SET name = $3, description = $4, position = $5, updated_at = now()
			WHERE space_id = $1 AND id = $2`, spaceID, collectionID, name, description, position)
		if isDuplicateCollectionName(err) {
			return duplicateCollectionErr()
		}
		if err != nil {
			return err
		}
		updated, err = loadCollection(ctx, tx, spaceID, collectionID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) deleteCollection(w http.ResponseWriter, req *http.Request) {
	spaceID, collectionID, err := collectionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		tag, err := tx.Exec(ctx, "DELETE FROM shelf.collections WHERE space_id = $1 AND id = $2", spaceID, collectionID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) addBookToCollection(w http.ResponseWriter, req *http.Request) {
	spaceID, collectionID, bookID, err := collectionBookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var exists bool
		if err := tx.QueryRow(ctx, "SELECT true FROM shelf.collections WHERE space_id = $1 AND id = $2 FOR SHARE", spaceID, collectionID).Scan(&exists); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT true FROM shelf.books WHERE space_id = $1 AND id = $2 AND active FOR SHARE", spaceID, bookID).Scan(&exists); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO shelf.collection_books (collection_id, book_id)
			VALUES ($1, $2) ON CONFLICT (collection_id, book_id) DO NOTHING`, collectionID, bookID)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE shelf.collections SET updated_at = now() WHERE space_id = $1 AND id = $2", spaceID, collectionID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) removeBookFromCollection(w http.ResponseWriter, req *http.Request) {
	spaceID, collectionID, bookID, err := collectionBookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var exists bool
		if err := tx.QueryRow(ctx, "SELECT true FROM shelf.collections WHERE space_id = $1 AND id = $2 FOR SHARE", spaceID, collectionID).Scan(&exists); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM shelf.collection_books WHERE collection_id = $1 AND book_id = $2", collectionID, bookID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "UPDATE shelf.collections SET updated_at = now() WHERE space_id = $1 AND id = $2", spaceID, collectionID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
