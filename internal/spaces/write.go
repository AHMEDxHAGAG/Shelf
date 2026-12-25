package spaces

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func (r routes) rename(w http.ResponseWriter, req *http.Request) {
	id, _ := httpx.PathUUID(req, "spaceId")
	var input struct {
		Name     string `json:"name"`
		Revision string `json:"revision"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	revision, ok := httpx.ParseVersion(input.Revision, false)
	if !ok || !httpx.ValidText(input.Name, 120) {
		httpx.WriteError(w, req, httpx.Invalid("name", "revision"))
		return
	}
	var space Space
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, current int64) error {
		member, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req)
		if err != nil {
			return err
		}
		if current != revision {
			return httpx.Stale(current)
		}
		var currentName string
		if err := tx.QueryRow(ctx, "SELECT name FROM shelf.spaces WHERE id=$1", id).Scan(&currentName); err != nil {
			return err
		}
		nextName := strings.TrimSpace(input.Name)
		if nextName == currentName {
			space, err = Load(ctx, tx, id, member)
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.spaces SET name=$2, revision=revision+1
			WHERE id=$1`, id, nextName); err != nil {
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

type flagInput struct {
	Add    *bool `json:"can_add_books"`
	Edit   *bool `json:"can_edit_books"`
	Delete *bool `json:"can_delete_books"`
	Invite *bool `json:"can_invite"`
	Track  *bool `json:"can_track_progress"`
}

func (f *flagInput) flags() (policy.Flags, bool) {
	if f == nil || f.Add == nil || f.Edit == nil || f.Delete == nil || f.Invite == nil || f.Track == nil {
		return policy.Flags{}, false
	}
	return policy.Flags{Add: *f.Add, Edit: *f.Edit, Trash: *f.Delete, Invite: *f.Invite, Track: *f.Track}, true
}

func (r routes) updateMember(w http.ResponseWriter, req *http.Request) {
	var input struct {
		Version string     `json:"version"`
		Owner   *bool      `json:"is_owner"`
		Flags   *flagInput `json:"flags"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	flags, complete := input.Flags.flags()
	if !ok || !complete || input.Owner == nil || *input.Owner && !(flags.Add && flags.Edit && flags.Trash && flags.Invite && flags.Track) {
		httpx.WriteError(w, req, httpx.Invalid("version", "is_owner", "flags"))
		return
	}
	id, _ := httpx.PathUUID(req, "spaceId")
	target := req.PathValue("userId")
	var updated policy.Member
	err := r.memberWrite(req, id, target, &version, func(ctx context.Context, tx pgx.Tx, current policy.Member) (bool, error) {
		if current.Owner == *input.Owner && current.Flags == flags {
			updated = current
			return false, nil
		}
		if current.Owner && !*input.Owner {
			if err := replaceWitness(ctx, tx, id, target); err != nil {
				return false, err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE shelf.members SET is_owner=$3, can_add_books=$4, can_edit_books=$5,
			can_delete_books=$6, can_invite=$7, can_track_progress=$8, version=version+1
			WHERE space_id=$1 AND user_id=$2`, id, target, *input.Owner, flags.Add, flags.Edit, flags.Trash, flags.Invite, flags.Track)
		if err != nil {
			return false, err
		}
		if !flags.Invite {
			if err := revokeOutstanding(ctx, tx, id, target); err != nil {
				return false, err
			}
		}
		updated, err = policy.Require(ctx, tx, id, target, policy.Membership)
		return true, err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) removeMember(w http.ResponseWriter, req *http.Request) {
	query, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	values := query["version"]
	if len(values) != 1 {
		httpx.WriteError(w, req, httpx.Invalid("version"))
		return
	}
	version, ok := httpx.ParseVersion(values[0], false)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("version"))
		return
	}
	r.depart(w, req, req.PathValue("userId"), &version)
}

func (r routes) leave(w http.ResponseWriter, req *http.Request) {
	r.depart(w, req, auth.Subject(req.Context()), nil)
}

func (r routes) depart(w http.ResponseWriter, req *http.Request, target string, version *int64) {
	id, _ := httpx.PathUUID(req, "spaceId")
	err := r.memberWrite(req, id, target, version, func(ctx context.Context, tx pgx.Tx, current policy.Member) (bool, error) {
		if current.Owner {
			if err := replaceWitness(ctx, tx, id, target); err != nil {
				return false, err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE shelf.members SET left_at=now(), room_slot=NULL, is_owner=false,
			can_add_books=false, can_edit_books=false, can_delete_books=false,
			can_invite=false, can_track_progress=false, version=version+1
			WHERE space_id=$1 AND user_id=$2`, id, target)
		if err != nil {
			return false, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases WHERE space_id=$1 AND user_id=$2`, id, target); err != nil {
			return false, err
		}
		return true, revokeOutstanding(ctx, tx, id, target)
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) memberWrite(req *http.Request, spaceID uuid.UUID, target string, version *int64,
	write func(context.Context, pgx.Tx, policy.Member) (bool, error)) error {
	return r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		var current int64
		var owner bool
		if err := tx.QueryRow(ctx, `SELECT is_owner, version FROM shelf.members
			WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL FOR UPDATE`, spaceID, target).Scan(&owner, &current); err != nil {
			return err
		}
		if version != nil && *version != current {
			return httpx.Stale(current)
		}
		member, err := policy.Require(ctx, tx, spaceID, target, policy.Membership)
		if err != nil {
			return err
		}
		member.Owner = owner
		changed, err := write(ctx, tx, member)
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return db.BumpRevision(ctx, tx, spaceID)
	})
}

func replaceWitness(ctx context.Context, tx pgx.Tx, id uuid.UUID, departing string) error {
	var successor string
	err := tx.QueryRow(ctx, `SELECT user_id FROM shelf.members WHERE space_id=$1 AND user_id<>$2
		AND left_at IS NULL AND is_owner ORDER BY joined_at, user_id LIMIT 1`, id, departing).Scan(&successor)
	if errors.Is(err, pgx.ErrNoRows) {
		return &httpx.Error{Status: 409, Code: "last_owner", Message: "The space must have an active owner."}
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE shelf.spaces SET owner_witness=$3 WHERE id=$1 AND owner_witness=$2`, id, departing, successor)
	return err
}

func revokeOutstanding(ctx context.Context, tx pgx.Tx, id uuid.UUID, creator string) error {
	_, err := tx.Exec(ctx, `UPDATE shelf.invites SET revoked_at=now() WHERE space_id=$1 AND creator=$2
		AND revoked_at IS NULL AND expires_at>clock_timestamp() AND uses<max_uses`, id, creator)
	return err
}
