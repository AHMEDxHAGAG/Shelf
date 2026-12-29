package spaces

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type TransferResult struct {
	Pending   bool          `json:"pending,omitempty"`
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
	if input.Action != "reader" && input.Action != "leave" {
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
		var connected, legacy bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM shelf.drive_spaces WHERE space_id=$1),
          EXISTS(SELECT FROM shelf.edition_pdfs WHERE space_id=$1 AND retiring_at IS NULL AND storage_etag NOT LIKE 'drive:%')`, id).Scan(&connected, &legacy)
		if err != nil {
			return err
		}
		if legacy {
			return &httpx.Error{Status: 409, Code: "confirmation_required", Message: "Move all PDFs to Drive first. Restore any archived books with legacy PDFs before migrating."}
		}
		if connected {
			_, err = tx.Exec(ctx, "DELETE FROM shelf.drive_transfers WHERE space_id=$1 AND expires_at<=now()", id)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `INSERT INTO shelf.drive_transfers(space_id,owner_id,target_id,target_version,previous_action)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(space_id) DO NOTHING`, id, sub, input.Target, version, input.Action)
			if err != nil {
				return err
			}
			var same bool
			if err = tx.QueryRow(ctx, "SELECT target_id=$2 AND previous_action=$3 AND target_version=$4 FROM shelf.drive_transfers WHERE space_id=$1", id, input.Target, input.Action, version).Scan(&same); err != nil {
				return err
			}
			if !same {
				return &httpx.Error{Status: 409, Code: "confirmation_required", Message: "Cancel the current ownership request first."}
			}
			result.Pending = true
			result.Successor = target
			return nil
		}
		if err = CompleteTransfer(ctx, tx, id, sub, input.Target, version, input.Action); err != nil {
			return err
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

// CompleteTransfer runs under the space lock. The owner witness FK is deferred.
// Drive callers must switch the verified connection in the same transaction.
func CompleteTransfer(ctx context.Context, tx pgx.Tx, id uuid.UUID, sub, target string, version int64, action string) error {
	if action != "reader" && action != "leave" || sub == target {
		return httpx.Forbidden
	}
	tag, err := tx.Exec(ctx, `UPDATE shelf.members SET is_owner=false,
        role=CASE WHEN $3 THEN 'member' ELSE 'guest' END,
        can_moderate=false,can_add_books=false,can_edit_books=false,
        can_delete_books=false,can_invite=false,can_track_progress=$3,
        left_at=CASE WHEN $3 THEN NULL ELSE now() END,
        room_slot=CASE WHEN $3 THEN room_slot ELSE NULL END,version=version+1
        WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL AND is_owner`, id, sub, action == "reader")
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return httpx.Forbidden
	}
	tag, err = tx.Exec(ctx, `UPDATE shelf.members SET is_owner=true,role='owner',can_moderate=true,can_add_books=true,can_edit_books=true,
        can_delete_books=true,can_invite=true,can_track_progress=true,version=version+1
        WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL AND version=$3`, id, target, version)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return httpx.Unavailable
	}
	if _, err = tx.Exec(ctx, "UPDATE shelf.spaces SET owner_witness=$2,revision=revision+1 WHERE id=$1", id, target); err != nil {
		return err
	}
	if action == "leave" {
		if _, err = tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE space_id=$1 AND user_id=$2", id, sub); err != nil {
			return err
		}
	}
	return revokeOutstanding(ctx, tx, id, sub)
}
