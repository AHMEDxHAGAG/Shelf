package spaces

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const MaxSpaceMembers = 500
const RoomCapacity = 36

type Space struct {
	Community   *Community    `json:"community,omitempty"`
	ID          uuid.UUID     `json:"id"`
	Name        string        `json:"name"`
	Revision    string        `json:"revision"`
	Membership  policy.Member `json:"my_membership"`
	BookCount   *int          `json:"book_count,omitempty"`
	MemberCount int           `json:"member_count"`
	MaxMembers  int           `json:"max_members"`
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/join", r.join)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/community", r.configure)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/report", r.report)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/moderate", r.moderate)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/moderation", r.moderation)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/open-books", r.addOpen)
	mux.HandleFunc("GET /api/v1/spaces", r.list)
	mux.HandleFunc("POST /api/v1/spaces", r.create)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}", r.get)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/members", r.members)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}", r.rename)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}", r.delete)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/transfer-ownership", r.transferOwnership)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/members/{userId}", r.updateMember)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/members/{userId}", r.removeMember)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/leave", r.leave)
}

const (
	defaultSpacesLimit  = 100
	maxSpacesLimit      = 200
	defaultMembersLimit = 100
	maxMembersLimit     = 200
)

func (r routes) list(w http.ResponseWriter, req *http.Request) {
	ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	defer cancel()
	sub := auth.Subject(ctx)
	scope := httpx.CursorScope("spaces", sub)
	limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, defaultSpacesLimit, maxSpacesLimit, scope)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var afterAt *time.Time
	afterID := uuid.Nil
	if hasCursor {
		parsedID, ok := httpx.ParseUUID(after.ID)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("cursor"))
			return
		}
		at := after.At
		afterAt = &at
		afterID = parsedID
	}
	rows, err := r.database.Query(ctx, `SELECT s.id, s.name, s.revision::text, `+policy.MemberColumns+`,
			(SELECT count(*) FROM shelf.members cm WHERE cm.space_id = s.id AND cm.left_at IS NULL),
			(SELECT count(*) FROM shelf.books b WHERE b.space_id = s.id AND b.active),
			s.created_at, s.community
		FROM shelf.spaces s JOIN shelf.members m ON m.space_id = s.id
		JOIN shelf.profiles p ON p.id = m.user_id
		WHERE m.user_id = $1 AND m.left_at IS NULL AND s.archived_at IS NULL
			AND ($2::timestamptz IS NULL OR (s.created_at, s.id) > ($2, $3))
		ORDER BY s.created_at, s.id
		LIMIT $4`, sub, afterAt, afterID, limit+1)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	type spaceRow struct {
		space     Space
		createdAt time.Time
	}
	collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (spaceRow, error) {
		var entry spaceRow
		targets := append([]any{&entry.space.ID, &entry.space.Name, &entry.space.Revision}, entry.space.Membership.ScanTargets()...)
		targets = append(targets, &entry.space.MemberCount, &entry.space.BookCount, &entry.createdAt, &entry.space.Community)
		err := row.Scan(targets...)
		entry.space.MaxMembers = MaxSpaceMembers
		entry.space.Membership.JoinedAt = entry.space.Membership.JoinedAt.UTC()
		entry.createdAt = entry.createdAt.UTC()
		return entry, err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if len(collected) > limit {
		collected = collected[:limit]
		last := collected[len(collected)-1]
		w.Header().Set(httpx.NextCursorHeader, httpx.EncodeCursor(httpx.PageCursor{
			Scope: scope,
			At:    last.createdAt,
			ID:    last.space.ID.String(),
		}))
	}
	items := make([]Space, len(collected))
	for i, entry := range collected {
		items[i] = entry.space
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (r routes) create(w http.ResponseWriter, req *http.Request) {
	var draft struct {
		Community *Community `json:"community"`
		Editions  []string   `json:"open_books"`
		Name      string     `json:"name"`
	}
	if err := httpx.DecodeJSON(w, req, &draft); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !httpx.ValidText(draft.Name, 120) {
		httpx.WriteError(w, req, httpx.Invalid("name"))
		return
	}
	space := Space{ID: uuid.New(), Name: strings.TrimSpace(draft.Name), Community: draft.Community}
	if space.Community != nil {
		if !space.Community.Public || !space.Community.prepare(space.Name, space.ID, "") {
			httpx.WriteError(w, req, httpx.Invalid("community"))
			return
		}
	}
	sub := auth.Subject(req.Context())
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if err := auth.RequireProfile(ctx, tx, sub); err != nil {
			return err
		}
		if space.Community != nil {
			if err := requirePublishing(ctx, tx); err != nil {
				return err
			}
		}
		err := tx.QueryRow(ctx, `INSERT INTO shelf.spaces (name, owner_witness,id,community) VALUES ($1, $2,$3,$4)
			RETURNING id, revision::text`, space.Name, sub, space.ID, jsonParam(space.Community)).Scan(&space.ID, &space.Revision)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books,
			can_edit_books, can_delete_books, can_invite, can_track_progress, room_slot)
			VALUES ($1, $2, true, true, true, true, true, true, CASE WHEN $3 THEN NULL ELSE 0 END)`, space.ID, sub, space.Community != nil); err != nil {
			return err
		}
		space.Membership, err = policy.Require(ctx, tx, space.ID, sub, policy.Membership)
		space.MemberCount = 1
		space.MaxMembers = MaxSpaceMembers
		if err != nil {
			return err
		}
		return seed(ctx, tx, space.ID, sub, draft.Editions)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, space)
}

func (r routes) get(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	space := Space{ID: id}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req)
		if err != nil {
			return err
		}
		space, err = Load(ctx, tx, id, member)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, space)
}

func (r routes) members(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	scope := httpx.CursorScope("members", id)
	var members []policy.Member
	var nextCursor string
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, defaultMembersLimit, maxMembersLimit, scope)
		if err != nil {
			return err
		}
		var afterAt *time.Time
		if hasCursor {
			at := after.At
			afterAt = &at
		}
		rows, err := tx.Query(ctx, `SELECT `+policy.MemberColumns+`
			FROM shelf.members m JOIN shelf.profiles p ON p.id = m.user_id
			WHERE m.space_id = $1 AND m.left_at IS NULL
				AND ($2::timestamptz IS NULL OR (m.joined_at, m.user_id) > ($2, $3))
			ORDER BY m.joined_at, m.user_id
			LIMIT $4`, id, afterAt, after.ID, limit+1)
		if err != nil {
			return err
		}
		members, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (policy.Member, error) {
			var member policy.Member
			err := row.Scan(member.ScanTargets()...)
			member.JoinedAt = member.JoinedAt.UTC()
			return member, err
		})
		if err != nil {
			return err
		}
		if len(members) > limit {
			members = members[:limit]
			last := members[len(members)-1]
			nextCursor = httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.JoinedAt,
				ID:    last.Profile.ID,
			})
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if nextCursor != "" {
		w.Header().Set(httpx.NextCursorHeader, nextCursor)
	}
	httpx.JSON(w, http.StatusOK, members)
}

func Load(ctx context.Context, q db.Queryer, id uuid.UUID, member policy.Member) (Space, error) {
	space := Space{ID: id, Membership: member, MaxMembers: MaxSpaceMembers}
	err := q.QueryRow(ctx, `SELECT s.name, s.revision::text,s.community,
			(SELECT count(*) FROM shelf.members cm WHERE cm.space_id = s.id AND cm.left_at IS NULL)
		FROM shelf.spaces s WHERE s.id = $1`, id).
		Scan(&space.Name, &space.Revision, &space.Community, &space.MemberCount)
	return space, err
}
