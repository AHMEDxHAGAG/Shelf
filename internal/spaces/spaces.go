package spaces

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Space struct {
	ID         uuid.UUID     `json:"id"`
	Name       string        `json:"name"`
	Revision   string        `json:"revision"`
	Membership policy.Member `json:"my_membership"`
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
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/leave", r.leave)
}

func (r routes) list(w http.ResponseWriter, req *http.Request) {
	ctx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	defer cancel()
	rows, err := r.database.Query(ctx, `SELECT s.id, s.name, s.revision::text, `+policy.MemberColumns+`
		FROM shelf.spaces s JOIN shelf.members m ON m.space_id = s.id
		JOIN shelf.profiles p ON p.id = m.user_id
		WHERE m.user_id = $1 AND m.left_at IS NULL ORDER BY s.created_at, s.id`, auth.Subject(ctx))
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Space, error) {
		var space Space
		err := row.Scan(append([]any{&space.ID, &space.Name, &space.Revision}, space.Membership.ScanTargets()...)...)
		space.Membership.JoinedAt = space.Membership.JoinedAt.UTC()
		return space, err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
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
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books,
			can_edit_books, can_delete_books, can_invite, can_track_progress)
			VALUES ($1, $2, true, true, true, true, true, true)`, space.ID, sub); err != nil {
			return err
		}
		space.Membership, err = policy.Require(ctx, tx, space.ID, sub, policy.Membership)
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
	var members []policy.Member
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT `+policy.MemberColumns+`
			FROM shelf.members m JOIN shelf.profiles p ON p.id = m.user_id
			WHERE m.space_id = $1 AND m.left_at IS NULL ORDER BY m.joined_at, m.user_id`, id)
		if err != nil {
			return err
		}
		members, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (policy.Member, error) {
			var member policy.Member
			err := row.Scan(member.ScanTargets()...)
			member.JoinedAt = member.JoinedAt.UTC()
			return member, err
		})
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, members)
}

func Load(ctx context.Context, q db.Queryer, id uuid.UUID, member policy.Member) (Space, error) {
	space := Space{ID: id, Membership: member}
	err := q.QueryRow(ctx, "SELECT name, revision::text FROM shelf.spaces WHERE id = $1", id).
		Scan(&space.Name, &space.Revision)
	return space, err
}
