package spaces

import (
	"context"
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
		Version     string     `json:"version"`
		Owner       *bool      `json:"is_owner"`
		Role        *string    `json:"role"`
		CanModerate *bool      `json:"can_moderate"`
		Flags       *flagInput `json:"flags"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok || (input.Owner != nil && *input.Owner) {
		httpx.WriteError(w, req, httpx.Invalid("version", "is_owner", "flags"))
		return
	}
	var requestedRole policy.Role
	if input.Role != nil {
		requestedRole = policy.Role(*input.Role)
		if !requestedRole.Valid() || requestedRole == policy.RoleOwner {
			httpx.WriteError(w, req, httpx.Invalid("role"))
			return
		}
	}
	var providedFlags policy.Flags
	hasFlags := input.Flags != nil
	if hasFlags {
		var complete bool
		providedFlags, complete = input.Flags.flags()
		if !complete {
			httpx.WriteError(w, req, httpx.Invalid("version", "is_owner", "flags"))
			return
		}
	}
	// Preserve legacy payload contract when neither role nor can_moderate is provided.
	if input.Role == nil && input.CanModerate == nil {
		if input.Owner == nil || !hasFlags {
			httpx.WriteError(w, req, httpx.Invalid("version", "is_owner", "flags"))
			return
		}
	}
	if input.Role != nil && requestedRole == policy.RoleCoOwner {
		if hasFlags && !policy.AllFlagsTrue(providedFlags) {
			httpx.WriteError(w, req, httpx.Invalid("flags"))
			return
		}
		if input.CanModerate != nil && !*input.CanModerate {
			httpx.WriteError(w, req, httpx.Invalid("can_moderate"))
			return
		}
	}

	id, _ := httpx.PathUUID(req, "spaceId")
	target := req.PathValue("userId")
	var updated policy.Member
	err := r.memberWrite(req, id, target, &version, func(ctx context.Context, tx pgx.Tx, actor, current policy.Member) (bool, error) {
		if current.Owner || actor.Profile.ID == target {
			return false, httpx.Forbidden
		}
		currentRole := current.EffectiveRole()
		nextRole := currentRole
		nextFlags := current.Flags
		nextCanModerate := current.CanModerate

		if input.Role != nil {
			nextRole = requestedRole
			if hasFlags {
				nextFlags = providedFlags
			} else {
				nextFlags = policy.DefaultFlagsForRole(nextRole)
			}
			switch nextRole {
			case policy.RoleCoOwner:
				nextFlags = policy.DefaultFlagsForRole(policy.RoleCoOwner)
				nextCanModerate = true
			case policy.RoleEditor:
				if input.CanModerate != nil {
					nextCanModerate = *input.CanModerate
				} else if currentRole != policy.RoleEditor {
					nextCanModerate = false
				}
			default:
				if input.CanModerate != nil && *input.CanModerate {
					return false, httpx.Invalid("can_moderate")
				}
				nextCanModerate = false
			}
		} else if input.CanModerate != nil {
			if hasFlags {
				nextFlags = providedFlags
				nextRole = policy.DeriveRole(false, nextFlags)
			}
			if nextRole == policy.RoleCoOwner {
				if !*input.CanModerate {
					return false, httpx.Invalid("can_moderate")
				}
				nextCanModerate = true
			} else if nextRole == policy.RoleEditor {
				nextCanModerate = *input.CanModerate
			} else {
				if *input.CanModerate {
					return false, httpx.Invalid("can_moderate")
				}
				nextCanModerate = false
			}
		} else {
			// Legacy flags-only PATCH.
			nextFlags = providedFlags
			nextRole = policy.DeriveRole(false, nextFlags)
			if nextRole != policy.RoleEditor {
				nextCanModerate = false
			}
		}

		// Strict rank invariant: actor must outrank both current and target role;
		// only the primary Owner may promote/demote Co-Owners.
		if !actor.CanManageRoleChange(currentRole, nextRole) {
			return false, httpx.Forbidden
		}
		if input.CanModerate != nil && nextCanModerate != current.CanModerate && !actor.CanToggleModerate(currentRole) {
			return false, httpx.Forbidden
		}

		if current.Role == nextRole && current.CanModerate == nextCanModerate && current.Flags == nextFlags {
			updated = current
			if restr, err := policy.LoadRestriction(ctx, tx, id, target); err != nil {
				return false, err
			} else {
				updated.Restrictions = restr
			}
			return false, nil
		}
		_, err := tx.Exec(ctx, `UPDATE shelf.members
			SET role=$3, can_moderate=$4, can_add_books=$5, can_edit_books=$6,
				can_delete_books=$7, can_invite=$8, can_track_progress=$9, version=version+1
			WHERE space_id=$1 AND user_id=$2`,
			id, target, string(nextRole), nextCanModerate,
			nextFlags.Add, nextFlags.Edit, nextFlags.Trash, nextFlags.Invite, nextFlags.Track)
		if err != nil {
			return false, err
		}
		if !nextFlags.Invite {
			if err := revokeOutstanding(ctx, tx, id, target); err != nil {
				return false, err
			}
		}
		updated, err = policy.Require(ctx, tx, id, target, policy.Membership)
		if err != nil {
			return false, err
		}
		updated.Restrictions, err = policy.LoadRestriction(ctx, tx, id, target)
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
	err := r.memberWrite(req, id, target, version, func(ctx context.Context, tx pgx.Tx, actor, current policy.Member) (bool, error) {
		if current.Owner {
			return false, &httpx.Error{Status: 409, Code: "last_owner", Message: "Transfer ownership before leaving."}
		}
		if actor.Profile.ID != target && !actor.CanManageRoleChange(current.EffectiveRole(), policy.RoleGuest) {
			return false, httpx.Forbidden
		}
		if err := kickMemberTx(ctx, tx, id, target); err != nil {
			return false, err
		}
		return true, nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) memberWrite(req *http.Request, spaceID uuid.UUID, target string, version *int64,
	write func(context.Context, pgx.Tx, policy.Member, policy.Member) (bool, error)) error {
	return r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		actor, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req)
		if err != nil {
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
		changed, err := write(ctx, tx, actor, member)
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		return db.BumpRevision(ctx, tx, spaceID)
	})
}

func revokeOutstanding(ctx context.Context, tx pgx.Tx, id uuid.UUID, creator string) error {
	_, err := tx.Exec(ctx, `UPDATE shelf.invites SET revoked_at=now() WHERE space_id=$1 AND creator=$2
		AND revoked_at IS NULL AND expires_at>clock_timestamp() AND uses<max_uses`, id, creator)
	return err
}
