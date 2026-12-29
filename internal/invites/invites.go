package invites

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Invite struct {
	ID        uuid.UUID  `json:"id"`
	Creator   string     `json:"creator"`
	ExpiresAt time.Time  `json:"expires_at"`
	RevokedAt *time.Time `json:"revoked_at"`
	MaxUses   int        `json:"max_uses"`
	Uses      int        `json:"uses"`
	CreatedAt time.Time  `json:"created_at"`
}

type InvitePreview struct {
	SpaceName string    `json:"space_name"`
	Valid     bool      `json:"valid"`
	ExpiresAt time.Time `json:"expires_at"`
}

const invitePreviewBodyLimit = 4 << 10

const columns = "id, creator, expires_at, revoked_at, max_uses, uses, created_at"

var unavailable = &httpx.Error{Status: 404, Code: "invite_unavailable", Message: "The invite is unavailable."}
var spaceFull = &httpx.Error{Status: 409, Code: "space_full", Message: "This space is full. A spot opens when someone leaves."}
var spaceBanned = &httpx.Error{Status: 403, Code: "space_banned", Message: "You are banned from this space."}

func scan(row pgx.Row) (Invite, error) {
	var item Invite
	err := row.Scan(&item.ID, &item.Creator, &item.ExpiresAt, &item.RevokedAt, &item.MaxUses, &item.Uses, &item.CreatedAt)
	item.ExpiresAt, item.CreatedAt = item.ExpiresAt.UTC(), item.CreatedAt.UTC()
	if item.RevokedAt != nil {
		stamp := item.RevokedAt.UTC()
		item.RevokedAt = &stamp
	}
	return item, err
}

type routes struct {
	database *db.DB
	origin   func(*http.Request) string
}

func Register(mux policy.Registrar, database *db.DB, origin func(*http.Request) string) {
	r := routes{database, origin}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/invites", r.list)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/invites", r.create)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/invites/{inviteId}", r.revoke)
	mux.HandleFunc("POST /api/v1/invites/accept", r.accept)
}

func RegisterPublic(mux *http.ServeMux, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("POST /api/v1/invites/preview", r.preview)
}

func decodeTokenHash(token string) ([32]byte, bool) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if len(token) != 43 || err != nil || len(raw) != 32 {
		return [32]byte{}, false
	}
	return sha256.Sum256([]byte(token)), true
}

const (
	defaultInvitesLimit = 100
	maxInvitesLimit     = 200
)

func (r routes) list(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var items []Invite
	var nextCursor string
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, id, sub, req)
		if err != nil {
			return err
		}
		scope := httpx.CursorScope("invites", id, member.IsOwnerOrCoOwner(), sub)
		limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, defaultInvitesLimit, maxInvitesLimit, scope)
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
		rows, err := tx.Query(ctx, "SELECT "+columns+` FROM shelf.invites
			WHERE space_id=$1 AND ($2::boolean OR creator=$3)
				AND ($4::timestamptz IS NULL OR (created_at, id) < ($4, $5))
			ORDER BY created_at DESC, id DESC
			LIMIT $6`, id, member.IsOwnerOrCoOwner(), sub, afterAt, afterID, limit+1)
		if err != nil {
			return err
		}
		items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Invite, error) { return scan(row) })
		if err != nil {
			return err
		}
		if len(items) > limit {
			items = items[:limit]
			last := items[len(items)-1]
			nextCursor = httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.CreatedAt,
				ID:    last.ID.String(),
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
	httpx.JSON(w, http.StatusOK, items)
}

func (r routes) create(w http.ResponseWriter, req *http.Request) {
	id, _ := httpx.PathUUID(req, "spaceId")
	maxUses, hours := 1, 72
	input := struct {
		MaxUses *int `json:"max_uses"`
		Hours   *int `json:"hours"`
	}{&maxUses, &hours}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.MaxUses == nil || input.Hours == nil || *input.MaxUses < 1 || *input.MaxUses > 100 || *input.Hours < 1 || *input.Hours > 720 {
		httpx.WriteError(w, req, httpx.Invalid("max_uses", "hours"))
		return
	}
	origin := r.origin(req)
	if origin == "" {
		httpx.WriteError(w, req, httpx.Forbidden)
		return
	}
	var secret [32]byte
	rand.Read(secret[:])
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	hash := sha256.Sum256([]byte(token))
	sub := auth.Subject(req.Context())
	var invite Invite
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, id, sub, req); err != nil {
			return err
		}
		var err error
		invite, err = scan(tx.QueryRow(ctx, `INSERT INTO shelf.invites (space_id, creator, token_hash, expires_at, max_uses)
			SELECT $1, $2, $3, now() + make_interval(hours => $4), $5 RETURNING `+columns, id, sub, hash[:], *input.Hours, *input.MaxUses))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	httpx.JSON(w, http.StatusCreated, struct {
		Invite  Invite `json:"invite"`
		JoinURL string `json:"join_url"`
	}{invite, origin + "/join#token=" + token})
}

func (r routes) revoke(w http.ResponseWriter, req *http.Request) {
	id, _ := httpx.PathUUID(req, "spaceId")
	inviteID, err := httpx.PathUUID(req, "inviteId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, id, sub, req)
		if err != nil {
			return err
		}
		query := "SELECT id FROM shelf.invites WHERE space_id=$1 AND id=$2"
		args := []any{id, inviteID}
		if !member.IsOwnerOrCoOwner() {
			query += " AND creator=$3"
			args = append(args, sub)
		}
		var locked uuid.UUID
		if err := tx.QueryRow(ctx, query+" FOR UPDATE", args...).Scan(&locked); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE shelf.invites SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1", inviteID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) preview(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	var input struct {
		Token string `json:"token"`
	}
	if err := httpx.DecodeJSONLimit(w, req, &input, invitePreviewBodyLimit); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	hash, ok := decodeTokenHash(input.Token)
	if !ok {
		httpx.WriteError(w, req, unavailable)
		return
	}
	var result InvitePreview
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT s.name, i.expires_at
			FROM shelf.invites i
			JOIN shelf.spaces s ON s.id = i.space_id
			WHERE i.token_hash=$1
				AND i.revoked_at IS NULL
				AND i.uses<i.max_uses
				AND clock_timestamp()<i.expires_at
				AND EXISTS (SELECT 1 FROM shelf.members m WHERE m.space_id=i.space_id AND m.user_id=i.creator
					AND m.left_at IS NULL AND m.can_invite)`, hash[:]).Scan(&result.SpaceName, &result.ExpiresAt)
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			err = unavailable
		}
		httpx.WriteError(w, req, err)
		return
	}
	result.Valid = true
	result.ExpiresAt = result.ExpiresAt.UTC()
	httpx.JSON(w, http.StatusOK, result)
}

func (r routes) accept(w http.ResponseWriter, req *http.Request) {
	var input struct {
		Token string `json:"token"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	hash, ok := decodeTokenHash(input.Token)
	if !ok {
		httpx.WriteError(w, req, unavailable)
		return
	}
	sub := auth.Subject(req.Context())
	var result spaces.Space
	err := r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var id, inviteID uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT space_id, id FROM shelf.invites WHERE token_hash=$1", hash[:]).Scan(&id, &inviteID); err != nil {
			return err
		}
		if _, err := db.LockSpace(ctx, tx, id); err != nil {
			return err
		}
		var lockedID uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT id FROM shelf.invites WHERE space_id=$1 AND id=$2 FOR UPDATE", id, inviteID).
			Scan(&lockedID); err != nil {
			return err
		}
		var valid bool
		if err := tx.QueryRow(ctx, `SELECT i.token_hash=$3 AND i.revoked_at IS NULL
			AND i.uses<i.max_uses AND clock_timestamp()<i.expires_at
			AND EXISTS (SELECT 1 FROM shelf.members m WHERE m.space_id=i.space_id AND m.user_id=i.creator
				AND m.left_at IS NULL AND m.can_invite)
			FROM shelf.invites i WHERE i.space_id=$1 AND i.id=$2`, id, lockedID, hash[:]).Scan(&valid); err != nil {
			return err
		}
		if !valid {
			return unavailable
		}
		var banned bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM shelf.space_bans
			WHERE space_id=$1 AND user_id=$2
				AND (expires_at IS NULL OR expires_at > now())
		)`, id, sub).Scan(&banned); err != nil {
			return err
		}
		if banned {
			return spaceBanned
		}
		member, err := policy.Require(ctx, tx, id, sub, policy.Membership)
		if errors.Is(err, httpx.Unavailable) {
			var activeCount int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.members
				WHERE space_id=$1 AND left_at IS NULL`, id).Scan(&activeCount); err != nil {
				return err
			}
			if activeCount >= spaces.MaxSpaceMembers {
				return spaceFull
			}
			var slot int
			if err := tx.QueryRow(ctx, `SELECT s.slot
				FROM generate_series(0, $2 - 1) AS s(slot)
				WHERE NOT EXISTS (
					SELECT 1 FROM shelf.members m
					WHERE m.space_id=$1 AND m.left_at IS NULL AND m.room_slot=s.slot
				)
				ORDER BY s.slot
				LIMIT 1`, id, spaces.MaxSpaceMembers).Scan(&slot); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return spaceFull
				}
				return err
			}
			// A bearer subject may accept before syncing their display profile.
			// Profile sync replaces this default without affecting membership.
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles (id,display_name)
				VALUES ($1,'Shelf reader') ON CONFLICT (id) DO NOTHING`, sub); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id,user_id,role,can_moderate,can_track_progress,room_slot)
				VALUES ($1,$2,'member',false,true,$3) ON CONFLICT (space_id,user_id) DO UPDATE SET left_at=NULL, joined_at=now(),
				room_slot=$3, is_owner=false, role='member', can_moderate=false, can_add_books=false, can_edit_books=false, can_delete_books=false,
				can_invite=false, can_track_progress=true, version=shelf.members.version+1`, id, sub, slot); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "UPDATE shelf.invites SET uses=uses+1 WHERE id=$1", inviteID); err != nil {
				return err
			}
			if err := db.BumpRevision(ctx, tx, id); err != nil {
				return err
			}
			if err := activity.Record(ctx, tx, activity.Event{
				SpaceID: id,
				ActorID: sub,
				Kind:    activity.KindMemberJoined,
			}); err != nil {
				return err
			}
			member, err = policy.Require(ctx, tx, id, sub, policy.Membership)
		}
		if err != nil {
			return err
		}
		result, err = spaces.Load(ctx, tx, id, member)
		return err
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			err = unavailable
		}
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}
