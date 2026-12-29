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

const MaxSpaceMembers = 36

type Space struct {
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
	mux.HandleFunc("GET /api/v1/spaces", r.list)
	mux.HandleFunc("POST /api/v1/spaces", r.create)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}", r.get)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/members", r.members)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}", r.rename)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}", r.delete)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/transfer-ownership", r.transferOwnership)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/members/{userId}", r.updateMember)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/members/{userId}", r.removeMember)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/members/{userId}/kick", r.kickMember)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/members/{userId}/ban", r.banMember)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/members/{userId}/restrictions", r.restrictMember)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/bans", r.listBans)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/bans/{userId}", r.unbanMember)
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
			s.created_at,
			now(), mr.voice_muted_until, COALESCE(mr.voice_muted_forever, false),
			mr.chat_muted_until, COALESCE(mr.chat_muted_forever, false),
			COALESCE(mr.whiteboard_locked, false), COALESCE(mr.radio_locked, false),
			COALESCE(mr.reason, ''), mr.updated_by, mr.updated_at
		FROM shelf.spaces s JOIN shelf.members m ON m.space_id = s.id
		JOIN shelf.profiles p ON p.id = m.user_id
		LEFT JOIN shelf.member_restrictions mr ON mr.space_id = m.space_id AND mr.user_id = m.user_id
		WHERE m.user_id = $1 AND m.left_at IS NULL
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
		var serverNow time.Time
		var restr policy.Restrictions
		targets := append([]any{&entry.space.ID, &entry.space.Name, &entry.space.Revision}, entry.space.Membership.ScanTargets()...)
		targets = append(targets, &entry.space.MemberCount, &entry.space.BookCount, &entry.createdAt,
			&serverNow, &restr.VoiceMutedUntil, &restr.VoiceMutedForever,
			&restr.ChatMutedUntil, &restr.ChatMutedForever,
			&restr.WhiteboardLocked, &restr.RadioLocked,
			&restr.Reason, &restr.UpdatedBy, &restr.UpdatedAt)
		err := row.Scan(targets...)
		entry.space.MaxMembers = MaxSpaceMembers
		entry.space.Membership.Role = entry.space.Membership.EffectiveRole()
		entry.space.Membership.JoinedAt = entry.space.Membership.JoinedAt.UTC()
		entry.space.Membership.Restrictions = restr.ActiveCopy(serverNow)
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
		Name string `json:"name"`
	}
	if err := httpx.DecodeJSON(w, req, &draft); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !httpx.ValidText(draft.Name, 120) {
		httpx.WriteError(w, req, httpx.Invalid("name"))
		return
	}
	space := Space{Name: strings.TrimSpace(draft.Name)}
	sub := auth.Subject(req.Context())
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if err := auth.RequireProfile(ctx, tx, sub); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `INSERT INTO shelf.spaces (name, owner_witness) VALUES ($1, $2)
			RETURNING id, revision::text`, space.Name, sub).Scan(&space.ID, &space.Revision)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, role, can_moderate, can_add_books,
			can_edit_books, can_delete_books, can_invite, can_track_progress, room_slot)
			VALUES ($1, $2, true, 'owner', true, true, true, true, true, true, 0)`, space.ID, sub); err != nil {
			return err
		}
		space.Membership, err = policy.Require(ctx, tx, space.ID, sub, policy.Membership)
		space.MemberCount = 1
		space.MaxMembers = MaxSpaceMembers
		return err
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
		viewer, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req)
		if err != nil {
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
			member.Role = member.EffectiveRole()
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
		return policy.AttachRestrictions(ctx, tx, id, members, viewer)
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
	member.Role = member.EffectiveRole()
	if restr, err := policy.LoadRestriction(ctx, q, id, member.Profile.ID); err != nil {
		return Space{}, err
	} else {
		member.Restrictions = restr
	}
	space := Space{ID: id, Membership: member, MaxMembers: MaxSpaceMembers}
	err := q.QueryRow(ctx, `SELECT s.name, s.revision::text,
			(SELECT count(*) FROM shelf.members cm WHERE cm.space_id = s.id AND cm.left_at IS NULL)
		FROM shelf.spaces s WHERE s.id = $1`, id).
		Scan(&space.Name, &space.Revision, &space.MemberCount)
	return space, err
}
