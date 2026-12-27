package presence

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	EmoteTTLSeconds       = 4
	EmoteCooldownSeconds  = 3
	MaxBonkDistanceMeters = 3.6
)

var (
	errEmoteLimited           = errors.New("room emote cooldown")
	errEmoteTargetOptedOut    = &httpx.Error{Status: http.StatusConflict, Code: "target_opted_out", Message: "That friend has turned off playful bonks."}
	errEmoteTargetUnavailable = &httpx.Error{Status: http.StatusUnprocessableEntity, Code: "target_unavailable", Message: "Move closer to a friend who is browsing the room to bonk them."}
)

type EmoteInput struct {
	Kind         string `json:"kind"`
	TargetUserID string `json:"target_user_id,omitempty"`
}

type EmoteEvent struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	TargetUserID string `json:"target_user_id,omitempty"`
}

func validEmoteKind(kind string) bool {
	switch kind {
	case "wave", "cheer", "shush", "bonk":
		return true
	default:
		return false
	}
}

func (e *EmoteInput) valid(senderID, state string, senderPose *Pose) bool {
	if e == nil {
		return true
	}
	if state != "browsing" || !validEmoteKind(e.Kind) {
		return false
	}
	if e.Kind == "bonk" {
		target := e.TargetUserID
		if strings.TrimSpace(target) == "" || target != strings.TrimSpace(target) ||
			len(target) > 160 || strings.IndexFunc(target, unicode.IsControl) >= 0 || target == senderID {
			return false
		}
		return senderPose != nil && senderPose.valid() && senderPose.Stair == nil
	}
	return e.TargetUserID == ""
}

func canBonkTarget(caller, target *Pose) bool {
	if caller == nil || target == nil || !caller.valid() || !target.valid() {
		return false
	}
	if caller.Stair != nil || target.Stair != nil {
		return false
	}
	if (caller.Zone == "gallery") != (target.Zone == "gallery") {
		return false
	}
	return math.Hypot(*caller.X-*target.X, *caller.Z-*target.Z) <= MaxBonkDistanceMeters
}

func validateBonkTarget(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, callerPose *Pose, targetUserID string) error {
	var targetState string
	var targetPose *Pose
	err := tx.QueryRow(ctx, `SELECT l.state, l.pose
		FROM shelf.presence_leases l
		JOIN shelf.members m ON m.space_id = l.space_id AND m.user_id = l.user_id
		WHERE l.space_id = $1 AND l.user_id = $2
			AND m.left_at IS NULL
			AND l.membership_joined_at = m.joined_at
			AND l.expires_at > now()
		ORDER BY (l.state = 'reading') DESC, l.updated_at DESC, l.session_id
		LIMIT 1`, spaceID, targetUserID).Scan(&targetState, &targetPose)
	if errors.Is(err, pgx.ErrNoRows) {
		return errEmoteTargetUnavailable
	}
	if err != nil {
		return err
	}
	var optedOut bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(
		SELECT 1 FROM shelf.presence_leases l
		JOIN shelf.members m ON m.space_id = l.space_id AND m.user_id = l.user_id
		WHERE l.space_id = $1 AND l.user_id = $2
			AND m.left_at IS NULL
			AND l.membership_joined_at = m.joined_at
			AND l.expires_at > now()
			AND l.block_targeted_emotes
	)`, spaceID, targetUserID).Scan(&optedOut); err != nil {
		return err
	}
	if optedOut {
		return errEmoteTargetOptedOut
	}
	if targetState != "browsing" || !canBonkTarget(callerPose, targetPose) {
		return errEmoteTargetUnavailable
	}
	return nil
}

func marshalEmote(input *EmoteInput) (*string, error) {
	if input == nil {
		return nil, nil
	}
	event := EmoteEvent{
		ID:   uuid.NewString(),
		Kind: input.Kind,
	}
	if input.Kind == "bonk" {
		event.TargetUserID = input.TargetUserID
	}
	raw, err := json.Marshal(event)
	if err != nil {
		return nil, err
	}
	value := string(raw)
	return &value, nil
}

// filterVisibleEmotes strips expired emotes and any bonks whose target is no
// longer actively browsing in the room or has opted out of targeted effects.
func filterVisibleEmotes(entries []Entry, serverNow time.Time) {
	byUser := make(map[string]Entry, len(entries))
	for _, e := range entries {
		byUser[e.UserID] = e
	}
	cutoff := serverNow.Add(-EmoteTTLSeconds * time.Second)
	for i := range entries {
		e := &entries[i]
		if e.Emote == nil || e.EmoteUntil == nil || e.State != "browsing" {
			e.Emote, e.EmoteUntil = nil, nil
			continue
		}
		sentAt := e.EmoteUntil.Add(-EmoteTTLSeconds * time.Second)
		if !sentAt.After(cutoff) || !validEmoteKind(e.Emote.Kind) {
			e.Emote, e.EmoteUntil = nil, nil
			continue
		}
		if e.Emote.Kind == "bonk" {
			target, ok := byUser[e.Emote.TargetUserID]
			if !ok || target.State != "browsing" || target.NoBonks || e.Emote.TargetUserID == e.UserID {
				e.Emote, e.EmoteUntil = nil, nil
				continue
			}
		}
	}
}
