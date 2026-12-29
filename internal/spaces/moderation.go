package spaces

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const maxModerationReasonRunes = 500

type SpaceBan struct {
	UserID       string     `json:"user_id"`
	DisplayName  string     `json:"display_name"`
	AvatarURL    *string    `json:"avatar_url"`
	BannedBy     *string    `json:"banned_by"`
	BannedByName *string    `json:"banned_by_name"`
	Reason       string     `json:"reason"`
	CreatedAt    time.Time  `json:"created_at"`
	ExpiresAt    *time.Time `json:"expires_at"`
}

func validReason(raw string) (string, bool) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
		return "", false
	}
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxModerationReasonRunes {
		return "", false
	}
	return trimmed, true
}

// kickMemberTx ends an active membership, frees its room slot, deletes all live
// presence leases (disconnecting 3D room & WebRTC voice immediately), clears any
// hosted local radio stream, and revokes outstanding invites created by target.
func kickMemberTx(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, target string) error {
	if _, err := tx.Exec(ctx, `UPDATE shelf.members
		SET left_at=now(), room_slot=NULL, is_owner=false, role='guest', can_moderate=false,
			can_add_books=false, can_edit_books=false, can_delete_books=false,
			can_invite=false, can_track_progress=false, version=version+1
		WHERE space_id=$1 AND user_id=$2`, spaceID, target); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases WHERE space_id=$1 AND user_id=$2`, spaceID, target); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE shelf.room_radio
		SET host_user=NULL, host_voice=NULL, tuned_at=now()
		WHERE space_id=$1 AND host_user=$2`, spaceID, target); err != nil {
		return err
	}
	return revokeOutstanding(ctx, tx, spaceID, target)
}

func clearVoicePresenceTx(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, target string) error {
	if _, err := tx.Exec(ctx, `UPDATE shelf.presence_leases
		SET pose = CASE
				WHEN pose IS NULL OR jsonb_typeof(pose) <> 'object' THEN pose
				ELSE pose - 'voice' - 'mic' - 'camera'
			END,
			connections = (
				SELECT jsonb_object_agg(key, value)
				FROM jsonb_each(COALESCE(connections, '{}'::jsonb))
				WHERE key LIKE 'handoff:%' AND (value->>'expires_at')::timestamptz > now()
			)
		WHERE space_id=$1 AND user_id=$2`, spaceID, target); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE shelf.room_radio
		SET host_user=NULL, host_voice=NULL, tuned_at=now()
		WHERE space_id=$1 AND host_user=$2`, spaceID, target)
	return err
}

func (r routes) kickMember(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Reason string `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	reason, ok := validReason(input.Reason)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	sub := auth.Subject(req.Context())
	target := req.PathValue("userId")
	if strings.TrimSpace(target) == "" {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		actor, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if target == sub {
			return httpx.Forbidden
		}
		targetMember, err := policy.Require(ctx, tx, spaceID, target, policy.Membership)
		if err != nil {
			return err
		}
		if targetMember.Owner || !actor.CanKickOrBan(targetMember.EffectiveRole()) {
			return httpx.Forbidden
		}
		if err := kickMemberTx(ctx, tx, spaceID, target); err != nil {
			return err
		}
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: sub,
			Kind:    activity.KindMemberKicked,
			Payload: map[string]any{
				"target_user_id": target,
				"target_name":    targetMember.Profile.DisplayName,
				"reason":         reason,
			},
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) banMember(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Reason    string     `json:"reason"`
		ExpiresAt *time.Time `json:"expires_at"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	reason, ok := validReason(input.Reason)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	var expiresAt *time.Time
	if input.ExpiresAt != nil {
		utc := input.ExpiresAt.UTC()
		if !utc.After(time.Now().UTC()) {
			httpx.WriteError(w, req, httpx.Invalid("expires_at"))
			return
		}
		expiresAt = &utc
	}
	sub := auth.Subject(req.Context())
	target := req.PathValue("userId")
	if strings.TrimSpace(target) == "" {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	var ban SpaceBan
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		actor, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if target == sub {
			return httpx.Forbidden
		}
		var targetName string
		var targetAvatar *string
		targetMember, err := policy.Require(ctx, tx, spaceID, target, policy.Membership)
		if err == nil {
			if targetMember.Owner || !actor.CanKickOrBan(targetMember.EffectiveRole()) {
				return httpx.Forbidden
			}
			targetName = targetMember.Profile.DisplayName
			targetAvatar = targetMember.Profile.AvatarURL
			if err := kickMemberTx(ctx, tx, spaceID, target); err != nil {
				return err
			}
		} else if errors.Is(err, httpx.Unavailable) {
			if err := tx.QueryRow(ctx, `SELECT display_name, avatar_url FROM shelf.profiles WHERE id=$1`, target).
				Scan(&targetName, &targetAvatar); err != nil {
				return err
			}
		} else {
			return err
		}

		err = tx.QueryRow(ctx, `INSERT INTO shelf.space_bans (space_id, user_id, banned_by, reason, created_at, expires_at)
			VALUES ($1, $2, $3, $4, now(), $5)
			ON CONFLICT (space_id, user_id) DO UPDATE
			SET banned_by=EXCLUDED.banned_by, reason=EXCLUDED.reason, created_at=now(), expires_at=EXCLUDED.expires_at
			RETURNING user_id, banned_by, reason, created_at, expires_at`,
			spaceID, target, sub, reason, expiresAt).
			Scan(&ban.UserID, &ban.BannedBy, &ban.Reason, &ban.CreatedAt, &ban.ExpiresAt)
		if err != nil {
			return err
		}
		ban.DisplayName = targetName
		ban.AvatarURL = targetAvatar
		actorName := actor.Profile.DisplayName
		ban.BannedByName = &actorName
		ban.CreatedAt = ban.CreatedAt.UTC()
		if ban.ExpiresAt != nil {
			t := ban.ExpiresAt.UTC()
			ban.ExpiresAt = &t
		}
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return err
		}
		payload := map[string]any{
			"target_user_id": target,
			"target_name":    targetName,
			"reason":         reason,
		}
		if ban.ExpiresAt != nil {
			payload["expires_at"] = ban.ExpiresAt.Format(time.RFC3339)
		}
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: sub,
			Kind:    activity.KindMemberBanned,
			Payload: payload,
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, ban)
}

func (r routes) listBans(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	bans := []SpaceBan{}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT b.user_id, tp.display_name, tp.avatar_url,
				b.banned_by, bp.display_name, b.reason, b.created_at, b.expires_at
			FROM shelf.space_bans b
			JOIN shelf.profiles tp ON tp.id = b.user_id
			LEFT JOIN shelf.profiles bp ON bp.id = b.banned_by
			WHERE b.space_id = $1 AND (b.expires_at IS NULL OR b.expires_at > now())
			ORDER BY b.created_at DESC, b.user_id ASC`, spaceID)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (SpaceBan, error) {
			var item SpaceBan
			err := row.Scan(&item.UserID, &item.DisplayName, &item.AvatarURL,
				&item.BannedBy, &item.BannedByName, &item.Reason, &item.CreatedAt, &item.ExpiresAt)
			item.CreatedAt = item.CreatedAt.UTC()
			if item.ExpiresAt != nil {
				t := item.ExpiresAt.UTC()
				item.ExpiresAt = &t
			}
			return item, err
		})
		if err != nil {
			return err
		}
		if items != nil {
			bans = items
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, bans)
}

func (r routes) unbanMember(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	target := req.PathValue("userId")
	if strings.TrimSpace(target) == "" {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		var removedUser string
		if err := tx.QueryRow(ctx, `DELETE FROM shelf.space_bans WHERE space_id=$1 AND user_id=$2 RETURNING user_id`,
			spaceID, target).Scan(&removedUser); err != nil {
			return err
		}
		var targetName string
		_ = tx.QueryRow(ctx, `SELECT display_name FROM shelf.profiles WHERE id=$1`, target).Scan(&targetName)
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: sub,
			Kind:    activity.KindMemberUnbanned,
			Payload: map[string]any{
				"target_user_id": target,
				"target_name":    targetName,
			},
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) restrictMember(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		VoiceMutedUntil   *time.Time `json:"voice_muted_until"`
		VoiceMutedForever bool       `json:"voice_muted_forever"`
		ChatMutedUntil    *time.Time `json:"chat_muted_until"`
		ChatMutedForever  bool       `json:"chat_muted_forever"`
		WhiteboardLocked  bool       `json:"whiteboard_locked"`
		RadioLocked       bool       `json:"radio_locked"`
		Reason            string     `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	reason, ok := validReason(input.Reason)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	now := time.Now().UTC()
	var voiceUntil, chatUntil *time.Time
	if !input.VoiceMutedForever && input.VoiceMutedUntil != nil {
		t := input.VoiceMutedUntil.UTC()
		if !t.After(now) {
			httpx.WriteError(w, req, httpx.Invalid("voice_muted_until"))
			return
		}
		voiceUntil = &t
	}
	if !input.ChatMutedForever && input.ChatMutedUntil != nil {
		t := input.ChatMutedUntil.UTC()
		if !t.After(now) {
			httpx.WriteError(w, req, httpx.Invalid("chat_muted_until"))
			return
		}
		chatUntil = &t
	}
	sub := auth.Subject(req.Context())
	target := req.PathValue("userId")
	if strings.TrimSpace(target) == "" {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}

	var updated policy.Member
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		actor, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if target == sub {
			return httpx.Forbidden
		}
		targetMember, err := policy.Require(ctx, tx, spaceID, target, policy.Membership)
		if err != nil {
			return err
		}
		if targetMember.Owner || !actor.CanSoftModerate(targetMember.EffectiveRole()) {
			return httpx.Forbidden
		}
		voiceActive := input.VoiceMutedForever || voiceUntil != nil
		chatActive := input.ChatMutedForever || chatUntil != nil
		hasAny := voiceActive || chatActive || input.WhiteboardLocked || input.RadioLocked
		if !hasAny {
			if _, err := tx.Exec(ctx, `DELETE FROM shelf.member_restrictions WHERE space_id=$1 AND user_id=$2`,
				spaceID, target); err != nil {
				return err
			}
			targetMember.Restrictions = nil
		} else {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.member_restrictions
					(space_id, user_id, voice_muted_until, voice_muted_forever,
					 chat_muted_until, chat_muted_forever, whiteboard_locked, radio_locked,
					 reason, updated_by, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
				ON CONFLICT (space_id, user_id) DO UPDATE
				SET voice_muted_until=EXCLUDED.voice_muted_until,
					voice_muted_forever=EXCLUDED.voice_muted_forever,
					chat_muted_until=EXCLUDED.chat_muted_until,
					chat_muted_forever=EXCLUDED.chat_muted_forever,
					whiteboard_locked=EXCLUDED.whiteboard_locked,
					radio_locked=EXCLUDED.radio_locked,
					reason=EXCLUDED.reason,
					updated_by=EXCLUDED.updated_by,
					updated_at=now()`,
				spaceID, target, voiceUntil, input.VoiceMutedForever,
				chatUntil, input.ChatMutedForever, input.WhiteboardLocked, input.RadioLocked,
				reason, sub); err != nil {
				return err
			}
			targetMember.Restrictions, err = policy.LoadRestriction(ctx, tx, spaceID, target)
			if err != nil {
				return err
			}
		}
		if voiceActive {
			if err := clearVoicePresenceTx(ctx, tx, spaceID, target); err != nil {
				return err
			}
		} else if input.RadioLocked {
			if _, err := tx.Exec(ctx, `UPDATE shelf.room_radio
				SET host_user=NULL, host_voice=NULL, tuned_at=now()
				WHERE space_id=$1 AND host_user=$2`, spaceID, target); err != nil {
				return err
			}
		}
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return err
		}
		payload := map[string]any{
			"target_user_id":      target,
			"target_name":         targetMember.Profile.DisplayName,
			"voice_muted_forever": input.VoiceMutedForever,
			"chat_muted_forever":  input.ChatMutedForever,
			"whiteboard_locked":   input.WhiteboardLocked,
			"radio_locked":        input.RadioLocked,
			"reason":              reason,
		}
		if voiceUntil != nil {
			payload["voice_muted_until"] = voiceUntil.Format(time.RFC3339)
		}
		if chatUntil != nil {
			payload["chat_muted_until"] = chatUntil.Format(time.RFC3339)
		}
		if err := activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: sub,
			Kind:    activity.KindMemberRestricted,
			Payload: payload,
		}); err != nil {
			return err
		}
		updated = targetMember
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}
