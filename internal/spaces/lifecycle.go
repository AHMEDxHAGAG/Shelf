package spaces

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/jackc/pgx/v5"
)

type TransferResult struct {
	Space     *Space        `json:"space"`
	Successor policy.Member `json:"successor"`
}

func (r routes) transferOwnership(w http.ResponseWriter, req *http.Request) {
	id, _ := httpx.PathUUID(req, "spaceId")
	var input struct {
		Revision string `json:"revision"`
		Target   string `json:"target_user_id"`
		Version  string `json:"target_version"`
		Action   string `json:"previous_owner_action"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	revision, validRevision := httpx.ParseVersion(input.Revision, false)
	version, validVersion := httpx.ParseVersion(input.Version, false)
	sub := auth.Subject(req.Context())
	var invalid []string
	if !validRevision {
		invalid = append(invalid, "revision")
	}
	if strings.TrimSpace(input.Target) == "" || input.Target == sub {
		invalid = append(invalid, "target_user_id")
	}
	if !validVersion {
		invalid = append(invalid, "target_version")
	}
	if input.Action != "reader" && input.Action != "leave" && input.Action != "stay_owner" {
		invalid = append(invalid, "previous_owner_action")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	var result TransferResult
	err := r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, current int64) error {
		if _, err := policy.RequireRoute(ctx, tx, id, sub, req); err != nil {
			return err
		}
		if current != revision {
			return httpx.Stale(current)
		}
		var targetVersion int64
		if err := tx.QueryRow(ctx, `SELECT version FROM shelf.members
			WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL FOR UPDATE`, id, input.Target).Scan(&targetVersion); err != nil {
			return err
		}
		if targetVersion != version {
			return httpx.Stale(targetVersion)
		}
		target, err := policy.Require(ctx, tx, id, input.Target, policy.Membership)
		if err != nil {
			return err
		}
		if !target.Owner {
			tag, err := tx.Exec(ctx, `UPDATE shelf.members SET is_owner=true,can_add_books=true,can_edit_books=true,
				can_delete_books=true,can_invite=true,can_track_progress=true,version=version+1
				WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL`, id, input.Target)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return httpx.Unavailable
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.spaces SET owner_witness=$2,revision=revision+1 WHERE id=$1", id, input.Target); err != nil {
			return err
		}
		if input.Action != "stay_owner" {
			tag, err := tx.Exec(ctx, `UPDATE shelf.members SET is_owner=false,can_add_books=false,can_edit_books=false,
				can_delete_books=false,can_invite=false,can_track_progress=$3,
				left_at=CASE WHEN $3 THEN NULL ELSE now() END,
				room_slot=CASE WHEN $3 THEN room_slot ELSE NULL END,
				version=version+1
				WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL AND is_owner`, id, sub, input.Action == "reader")
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return httpx.Forbidden
			}
			if input.Action == "leave" {
				if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases WHERE space_id=$1 AND user_id=$2`, id, sub); err != nil {
					return err
				}
			}
			if err := revokeOutstanding(ctx, tx, id, sub); err != nil {
				return err
			}
		}
		result.Successor, err = policy.Require(ctx, tx, id, input.Target, policy.Membership)
		if err != nil {
			return err
		}
		if input.Action != "leave" {
			member, err := policy.Require(ctx, tx, id, sub, policy.Membership)
			if err != nil {
				return err
			}
			space, err := Load(ctx, tx, id, member)
			result.Space = &space
			return err
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}
