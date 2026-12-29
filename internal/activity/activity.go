package activity

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Kind string

const (
	KindBookAdded        Kind = "book_added"
	KindBookRestored     Kind = "book_restored"
	KindBookTrashed      Kind = "book_trashed"
	KindBookPurged       Kind = "book_purged"
	KindMemberJoined     Kind = "member_joined"
	KindBookStarted      Kind = "book_started"
	KindBookFinished     Kind = "book_finished"
	KindChapterMilestone Kind = "chapter_milestone"
)

const (
	defaultLimit = 30
	maxLimit     = 100
)

type Event struct {
	SpaceID uuid.UUID
	ActorID string
	BookID  *uuid.UUID
	Kind    Kind
	Payload map[string]any
}

type Item struct {
	ID             string          `json:"id"`
	SpaceID        uuid.UUID       `json:"space_id"`
	Kind           Kind            `json:"kind"`
	ActorID        *string         `json:"actor_id"`
	ActorName      *string         `json:"actor_name"`
	ActorAvatarURL *string         `json:"actor_avatar_url"`
	BookID         *uuid.UUID      `json:"book_id"`
	BookTitle      *string         `json:"book_title"`
	BookAuthor     *string         `json:"book_author"`
	Payload        json.RawMessage `json:"payload"`
	CreatedAt      time.Time       `json:"created_at"`
}

type Page struct {
	Items []Item  `json:"items"`
	Next  *string `json:"next_cursor"`
}

// Record appends an activity event inside the caller's transaction.
func Record(ctx context.Context, tx pgx.Tx, event Event) error {
	var actorID *string
	if event.ActorID != "" {
		id := event.ActorID
		actorID = &id
	}
	payload := []byte("{}")
	if len(event.Payload) > 0 {
		raw, err := json.Marshal(event.Payload)
		if err != nil {
			return err
		}
		payload = raw
	}
	_, err := tx.Exec(ctx, `INSERT INTO shelf.activity_events (space_id, actor_id, book_id, kind, payload)
		VALUES ($1, $2, $3, $4, $5::jsonb)`,
		event.SpaceID, actorID, event.BookID, string(event.Kind), string(payload))
	return err
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/activity", r.list)
}

func (r routes) list(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	sub := auth.Subject(req.Context())
	var result Page
	result.Items = []Item{}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		canViewTrash := member.CanDeleteBooks()
		scope := httpx.CursorScope("activity", spaceID)
		limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, defaultLimit, maxLimit, scope)
		if err != nil {
			return err
		}
		var afterID *int64
		if hasCursor {
			parsed, parseErr := strconv.ParseInt(after.ID, 10, 64)
			if parseErr != nil || parsed <= 0 {
				return httpx.Invalid("cursor")
			}
			afterID = &parsed
		}
		rows, err := tx.Query(ctx, `SELECT
				e.id,
				e.space_id,
				e.kind,
				e.actor_id,
				p.display_name,
				p.avatar_url,
				e.book_id,
				b.title,
				b.author,
				e.payload,
				e.created_at
			FROM shelf.activity_events e
			LEFT JOIN shelf.profiles p ON p.id = e.actor_id
			LEFT JOIN shelf.books b ON b.space_id = e.space_id AND b.id = e.book_id
			WHERE e.space_id = $1
				AND CASE WHEN e.kind='book_trashed' THEN $4::boolean ELSE e.book_id IS NULL OR b.active END
				AND ($2::bigint IS NULL OR e.id < $2)
			ORDER BY e.id DESC
			LIMIT $3`, spaceID, afterID, limit+1, canViewTrash)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Item, error) {
			var item Item
			var seq int64
			var kind string
			var payload []byte
			err := row.Scan(
				&seq,
				&item.SpaceID,
				&kind,
				&item.ActorID,
				&item.ActorName,
				&item.ActorAvatarURL,
				&item.BookID,
				&item.BookTitle,
				&item.BookAuthor,
				&payload,
				&item.CreatedAt,
			)
			item.ID = strconv.FormatInt(seq, 10)
			item.Kind = Kind(kind)
			if len(payload) == 0 {
				item.Payload = json.RawMessage(`{}`)
			} else {
				item.Payload = json.RawMessage(payload)
			}
			item.CreatedAt = item.CreatedAt.UTC()
			return item, err
		})
		if err != nil {
			return err
		}
		if len(items) > limit {
			items = items[:limit]
			last := items[len(items)-1]
			encoded := httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.CreatedAt,
				ID:    last.ID,
			})
			result.Next = &encoded
		}
		result.Items = items
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}
