package presence

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	LeaseTTLSeconds         = 45
	HandoffTTLSeconds       = 30
	HandoffResultTTLSeconds = 12
	maxHandoffsPerLease     = 8
	handoffKeyPrefix        = "handoff:"
	maxBodyBytes            = 112 << 10
	maxSessionsPerUser      = 8
	staleCleanupBatchSize   = 100
)

var sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

type VoiceLink struct {
	From string `json:"from"`
	To   string `json:"to"`
	ID   string `json:"id"`
	Type string `json:"type"`
	SDP  string `json:"sdp"`
}

// BookHandoff is a recipient-only envelope stored in shelf.presence_leases.connections
// under "handoff:<peerUserID>". Neither third parties nor BroadcastChannel see it.
type BookHandoff struct {
	ID        string    `json:"id"`
	From      string    `json:"from"`
	To        string    `json:"to"`
	BookID    uuid.UUID `json:"book_id"`
	Status    string    `json:"status"`
	SentAt    time.Time `json:"sent_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

// HandoffRequest updates a recipient-only book handoff on PUT /presence/{sessionId}.
// For "offer" and "cancelled", To is the recipient; for "accepted" and "declined",
// To is the original sender being answered.
type HandoffRequest struct {
	ID     string     `json:"id"`
	To     string     `json:"to"`
	BookID *uuid.UUID `json:"book_id"`
	Status string     `json:"status"`
}

func (h *HandoffRequest) valid(sender, state string, pose *Pose) bool {
	if h == nil {
		return true
	}
	if !validSessionID(h.ID) || h.To == "" || h.To == sender || len(h.To) > 160 ||
		strings.TrimSpace(h.To) == "" || strings.IndexFunc(h.To, unicode.IsControl) >= 0 ||
		h.BookID == nil || *h.BookID == uuid.Nil {
		return false
	}
	switch h.Status {
	case "offer":
		return state == "browsing" && pose != nil && pose.Carrying && pose.BookID != nil && *pose.BookID == *h.BookID
	case "accepted", "declined", "cancelled":
		return true
	default:
		return false
	}
}

type Radio struct {
	HostUser  string    `json:"host_user,omitempty"`
	HostVoice string    `json:"host_voice,omitempty"`
	Station   string    `json:"station"`
	TunedAt   time.Time `json:"tuned_at"`
}

type Pose struct {
	BookID   *uuid.UUID `json:"book_id,omitempty"`
	Study    string     `json:"study,omitempty"`
	Voice    string     `json:"voice,omitempty"`
	Mic      bool       `json:"mic,omitempty"`
	Camera   bool       `json:"camera,omitempty"`
	X        *float64   `json:"x"`
	Z        *float64   `json:"z"`
	Yaw      *float64   `json:"yaw"`
	Zone     string     `json:"zone"`
	Seat     *int       `json:"seat,omitempty"`
	Stair    *float64   `json:"stair,omitempty"`
	Carrying bool       `json:"carrying,omitempty"`
}

func (p *Pose) valid() bool {
	if p == nil {
		return true
	}
	if p.X == nil || p.Z == nil || p.Yaw == nil || *p.X < 0 || *p.X > 18.8 || *p.Yaw < -3.142 || *p.Yaw > 3.142 {
		return false
	}
	if (p.Voice != "" && !validSessionID(p.Voice)) || ((p.Mic || p.Camera) && p.Voice == "") {
		return false
	}
	if p.Study != "" && (p.Seat == nil || p.BookID != nil || p.Carrying || strings.TrimSpace(p.Study) == "" || utf8.RuneCountInString(p.Study) > 80 || strings.IndexFunc(p.Study, unicode.IsControl) >= 0) {
		return false
	}
	if p.Stair != nil {
		return p.Seat == nil && (p.Zone == "lounge" || p.Zone == "gallery") &&
			*p.Stair >= 0 && *p.Stair <= 1 && *p.X >= 12 && *p.X <= 16.6 && *p.Z >= -1.8 && *p.Z <= 3.6
	}
	if p.Zone == "gallery" {
		return *p.Z >= -6.38 && *p.Z <= .2 && (p.Seat == nil || *p.Seat >= 20 && *p.Seat < 32)
	}
	return (p.Zone == "stacks" || p.Zone == "lounge" || p.Zone == "desks") &&
		*p.Z >= 0 && *p.Z <= 13.2 && (p.Seat == nil || *p.Seat >= 0 && *p.Seat < 20 || *p.Seat >= 32 && *p.Seat < 39)
}

func validMessage(s string, state string) bool {
	return state == "browsing" && strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 160 && strings.IndexFunc(s, unicode.IsControl) < 0
}

func validTyping(typing *bool, state string) bool {
	return typing == nil || !*typing || state == "browsing"
}

var (
	errChatLimited        = errors.New("room chat cooldown")
	errHandoffUnavailable = errors.New("book handoff unavailable")
)

type Entry struct {
	Link         *VoiceLink  `json:"link,omitempty"`
	Pose         *Pose       `json:"pose,omitempty"`
	Message      *string     `json:"message,omitempty"`
	MessageUntil *time.Time  `json:"message_until,omitempty"`
	Emote        *EmoteEvent `json:"emote,omitempty"`
	EmoteUntil   *time.Time  `json:"emote_until,omitempty"`
	NoBonks      bool        `json:"no_bonks,omitempty"`
	VoiceMuted   bool        `json:"voice_muted,omitempty"`
	UserID       string      `json:"user_id"`
	State        string      `json:"state"`
	Slot         *int        `json:"slot"`
	TypingUntil  *time.Time  `json:"typing_until,omitempty"`
}

type Snapshot struct {
	Radio           *Radio               `json:"radio,omitempty"`
	Handoffs        []BookHandoff        `json:"handoffs,omitempty"`
	MyRestrictions  *policy.Restrictions `json:"my_restrictions,omitempty"`
	ServerTime      time.Time            `json:"server_time"`
	LeaseTTLSeconds int                  `json:"lease_ttl_seconds"`
	Members         []Entry              `json:"members"`
}

type muteDetails struct {
	Until   *time.Time `json:"until"`
	Forever bool       `json:"forever"`
}

func voiceMutedError(r *policy.Restrictions) *httpx.Error {
	return &httpx.Error{
		Status:  http.StatusForbidden,
		Code:    "voice_muted",
		Message: "You are muted in voice chat.",
		Details: muteDetails{Until: r.VoiceMutedUntil, Forever: r.VoiceMutedForever},
	}
}

func chatMutedError(r *policy.Restrictions) *httpx.Error {
	return &httpx.Error{
		Status:  http.StatusForbidden,
		Code:    "chat_muted",
		Message: "You are muted in room chat.",
		Details: muteDetails{Until: r.ChatMutedUntil, Forever: r.ChatMutedForever},
	}
}

var radioLockedError = &httpx.Error{
	Status:  http.StatusForbidden,
	Code:    "radio_locked",
	Message: "You are locked from changing the room radio.",
}

type routes struct {
	database *db.DB
}

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/presence", r.get)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/presence/{sessionId}", r.put)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/presence/{sessionId}", r.release)
}

func validSessionID(raw string) bool {
	return sessionIDPattern.MatchString(raw)
}

func validState(s string) bool {
	return s == "browsing" || s == "reading"
}

func queryRoster(ctx context.Context, q db.Queryer, spaceID uuid.UUID, viewer string) (Snapshot, error) {
	var serverNow time.Time
	var radio *Radio
	if err := q.QueryRow(ctx, `SELECT now(), (SELECT jsonb_build_object('station',CASE WHEN station IN ('quiet','lofi') THEN station ELSE 'off' END,'tuned_at',tuned_at,'host_user',host_user,'host_voice',host_voice) FROM shelf.room_radio WHERE space_id=$1)`, spaceID).Scan(&serverNow, &radio); err != nil {
		return Snapshot{}, err
	}
	rows, err := q.Query(ctx, `WITH radio_info AS (
		SELECT host_user, host_voice
		FROM shelf.room_radio
		WHERE space_id=$1
	),
	active AS (
		SELECT m.user_id, m.room_slot, l.state, l.pose,
			bool_or(l.state='reading') OVER by_user AS effective_reading,
			first_value(l.message) OVER bubble AS message,
			first_value(l.message_at) OVER bubble AS sent,
			first_value(l.pose) OVER voice_pick AS voice_pose,
			first_value(
				CASE WHEN (l.connections->$2::text->>'sent')::timestamptz > now()-interval '25 seconds'
					AND l.connections->$2::text->'link'->>'from' = l.pose->>'voice'
					THEN l.connections->$2::text->'link' END
			) OVER voice_pick AS voice_link,
			max(l.typing_at) OVER (PARTITION BY m.user_id) AS typing_at,
			first_value(l.emote) OVER emote_win AS emote,
			first_value(l.emote_at) OVER emote_win AS emote_at,
			bool_or(l.block_targeted_emotes) OVER (PARTITION BY m.user_id) AS no_bonks,
			bool_or(COALESCE(mr.voice_muted_forever, false) OR (mr.voice_muted_until IS NOT NULL AND mr.voice_muted_until > now())) OVER (PARTITION BY m.user_id) AS voice_muted,
			row_number() OVER (
				PARTITION BY m.user_id
				ORDER BY (l.state='reading') DESC, l.updated_at DESC, l.session_id
			) AS priority
		FROM shelf.presence_leases l
		JOIN shelf.members m ON m.space_id=l.space_id AND m.user_id=l.user_id
		LEFT JOIN shelf.member_restrictions mr ON mr.space_id=l.space_id AND mr.user_id=l.user_id
		LEFT JOIN radio_info r ON r.host_user=l.user_id AND r.host_voice IS NOT NULL AND r.host_voice<>''
		WHERE l.space_id=$1 AND m.left_at IS NULL
			AND l.membership_joined_at=m.joined_at AND l.expires_at>now()
		WINDOW
			emote_win AS (PARTITION BY m.user_id ORDER BY (l.emote IS NOT NULL AND l.emote_at > now() - interval '4 seconds') DESC, l.emote_at DESC NULLS LAST),
			by_user AS (PARTITION BY m.user_id),
			bubble AS (PARTITION BY m.user_id ORDER BY l.message_at DESC NULLS LAST),
			voice_pick AS (
				PARTITION BY m.user_id
				ORDER BY
					(r.host_voice IS NOT NULL AND COALESCE(l.pose->>'voice', '')=r.host_voice) DESC,
					(COALESCE(l.pose->>'mic', 'false')='true') DESC,
					(COALESCE(l.pose->>'camera', 'false')='true') DESC,
					(COALESCE(l.pose->>'voice', '')<>'') DESC,
					l.session_id ASC
			)
	)
	SELECT user_id,
		CASE WHEN effective_reading THEN 'reading' ELSE 'browsing' END,
		room_slot,
		CASE
			WHEN voice_muted THEN CASE
				WHEN pose IS NULL OR jsonb_typeof(pose)<>'object' THEN NULL
				ELSE pose - 'voice' - 'mic' - 'camera'
			END
			WHEN pose IS NULL OR jsonb_typeof(pose)<>'object' THEN voice_pose
			WHEN COALESCE(voice_pose->>'voice', '')='' THEN pose - 'voice' - 'mic' - 'camera'
			ELSE (pose - 'voice' - 'mic' - 'camera') || jsonb_strip_nulls(jsonb_build_object(
				'voice', voice_pose->'voice', 'mic', voice_pose->'mic', 'camera', voice_pose->'camera'))
		END,
		CASE WHEN voice_muted THEN NULL ELSE voice_link END,
		CASE WHEN NOT effective_reading AND sent>now()-interval '10 seconds' THEN message END,
		CASE WHEN NOT effective_reading AND sent>now()-interval '10 seconds' AND message IS NOT NULL
			THEN sent+interval '10 seconds' END,
		CASE WHEN NOT effective_reading AND typing_at>now()-interval '4 seconds' AND (sent IS NULL OR typing_at>sent)
			THEN typing_at+interval '4 seconds' END,
		CASE WHEN NOT effective_reading AND emote_at>now()-interval '4 seconds' THEN emote END,
		CASE WHEN NOT effective_reading AND emote_at>now()-interval '4 seconds' AND emote IS NOT NULL
			THEN emote_at+interval '4 seconds' END,
		no_bonks,
		voice_muted
	FROM active WHERE priority=1
	ORDER BY room_slot NULLS LAST, user_id`, spaceID, viewer)
	if err != nil {
		return Snapshot{}, err
	}
	entries, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		err := row.Scan(&e.UserID, &e.State, &e.Slot, &e.Pose, &e.Link, &e.Message, &e.MessageUntil, &e.TypingUntil, &e.Emote, &e.EmoteUntil, &e.NoBonks, &e.VoiceMuted)
		return e, err
	})
	if err != nil {
		return Snapshot{}, err
	}
	if entries == nil {
		entries = []Entry{}
	}
	filterVisibleEmotes(entries, serverNow)
	// Only expose a local station while its original membership and audio session are live.
	if radio != nil && radio.HostVoice != "" {
		for _, e := range entries {
			if e.UserID == radio.HostUser && e.Pose != nil && e.Pose.Voice == radio.HostVoice {
				radio.Station = "local"
				break
			}
		}
		if radio.Station != "local" {
			radio.HostUser, radio.HostVoice = "", ""
		}
	}
	// Only return book handoff envelopes addressed directly to the authenticated viewer
	// from currently active members with live leases; hide offers for trashed/deleted books.
	var handoffs []BookHandoff
	if err := q.QueryRow(ctx, `SELECT COALESCE(jsonb_agg(h ORDER BY (h->>'sent_at')::timestamptz DESC), '[]'::jsonb)
		FROM (
			SELECT l.connections->('handoff:' || $2::text) AS h
			FROM shelf.presence_leases l
			JOIN shelf.members m ON m.space_id=l.space_id AND m.user_id=l.user_id
			WHERE l.space_id=$1::uuid AND m.left_at IS NULL
				AND l.membership_joined_at=m.joined_at AND l.expires_at>now()
				AND l.connections ? ('handoff:' || $2::text)
				AND l.connections->('handoff:' || $2::text)->>'to' = $2::text
				AND l.connections->('handoff:' || $2::text)->>'status' IN ('offer','accepted','declined','cancelled')
				AND (l.connections->('handoff:' || $2::text)->>'expires_at')::timestamptz > now()
				AND (
					l.connections->('handoff:' || $2::text)->>'status' <> 'offer'
					OR EXISTS (
						SELECT 1 FROM shelf.books b
						WHERE b.id = (l.connections->('handoff:' || $2::text)->>'book_id')::uuid
							AND b.space_id = $1::uuid
							AND b.deleted_at IS NULL
					)
				)
			ORDER BY (l.connections->('handoff:' || $2::text)->>'sent_at')::timestamptz DESC
			LIMIT 16
		) active_handoffs`, spaceID, viewer).Scan(&handoffs); err != nil {
		return Snapshot{}, err
	}
	if len(handoffs) == 0 {
		handoffs = nil
	}
	myRestrictions, err := policy.LoadRestriction(ctx, q, spaceID, viewer)
	if err != nil {
		return Snapshot{}, err
	}
	return Snapshot{
		Radio: radio, Handoffs: handoffs, MyRestrictions: myRestrictions, ServerTime: serverNow.UTC(),
		LeaseTTLSeconds: LeaseTTLSeconds,
		Members:         entries,
	}, nil
}

func (r routes) get(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		snap, err = queryRoster(ctx, tx, spaceID, sub)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
}

func (r routes) put(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sessionID := req.PathValue("sessionId")
	if !validSessionID(sessionID) {
		httpx.WriteError(w, req, httpx.Invalid("sessionId"))
		return
	}
	var input struct {
		Station             string               `json:"station"`
		Links               map[string]VoiceLink `json:"links"`
		Handoff             *HandoffRequest      `json:"handoff"`
		Pose                *Pose                `json:"pose"`
		Message             *string              `json:"message"`
		Typing              *bool                `json:"typing"`
		State               string               `json:"state"`
		Seq                 *int64               `json:"seq"`
		Emote               *EmoteInput          `json:"emote"`
		BlockTargetedEmotes *bool                `json:"block_targeted_emotes"`
	}
	if err := httpx.DecodeJSONLimit(w, req, &input, maxBodyBytes); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var invalid []string
	remoteStop := false
	if input.Station != "" {
		p := input.Pose
		near := p != nil && p.X != nil && p.Z != nil && p.Zone == "lounge" && math.Hypot(*p.X-8.55, *p.Z-7.81) <= 2.5
		remoteStop = !near && input.Station == "off" && p != nil && p.Voice != ""
		validStation := input.Station == "quiet" || input.Station == "lofi" || input.Station == "off" || (input.Station == "local" && p != nil && p.Voice != "")
		if !validStation || (!near && !remoteStop) {
			invalid = append(invalid, "station")
		}
	}
	if len(input.Links) > 8 {
		invalid = append(invalid, "links")
	}
	for user, link := range input.Links {
		if strings.HasPrefix(user, handoffKeyPrefix) || input.Pose == nil || !validSessionID(link.From) || link.From != input.Pose.Voice || !validSessionID(link.To) || !validSessionID(link.ID) ||
			len(user) > 160 || (link.Type != "offer" && link.Type != "answer") || !strings.HasPrefix(link.SDP, "v=0") || len(link.SDP) > 12000 {
			invalid = append(invalid, "links")
			break
		}
	}
	if !input.Handoff.valid(sub, input.State, input.Pose) {
		invalid = append(invalid, "handoff")
	}
	if !input.Pose.valid() {
		invalid = append(invalid, "pose")
	}
	if input.Message != nil && !validMessage(*input.Message, input.State) {
		invalid = append(invalid, "message")
	}
	if !validTyping(input.Typing, input.State) {
		invalid = append(invalid, "typing")
	}
	if input.Emote != nil && !input.Emote.valid(sub, input.State, input.Pose) {
		invalid = append(invalid, "emote")
	}
	if !validState(input.State) {
		invalid = append(invalid, "state")
	}
	if input.Seq == nil || *input.Seq < 0 {
		invalid = append(invalid, "seq")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}

	// QueryExecModeExec sends untyped parameters. Marshal the validated
	// struct explicitly, preserving SQL NULL for clients without poses.
	var pose *string
	if input.Pose != nil {
		raw, err := json.Marshal(input.Pose)
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		value := string(raw)
		pose = &value
	}
	emoteJSON, err := marshalEmote(input.Emote)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var snap Snapshot
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		restrictions, err := policy.LoadRestriction(ctx, tx, spaceID, sub)
		if err != nil {
			return err
		}
		var dbNow time.Time
		if err := tx.QueryRow(ctx, "SELECT now()").Scan(&dbNow); err != nil {
			return err
		}
		if restrictions.IsVoiceMuted(dbNow) {
			if len(input.Links) > 0 || input.Station == "local" {
				return voiceMutedError(restrictions)
			}
			if input.Pose != nil && (input.Pose.Mic || input.Pose.Voice != "" || input.Pose.Camera) {
				stripped := *input.Pose
				stripped.Mic = false
				stripped.Voice = ""
				stripped.Camera = false
				raw, err := json.Marshal(&stripped)
				if err != nil {
					return err
				}
				value := string(raw)
				pose = &value
			}
		}
		if restrictions.IsChatMuted(dbNow) {
			if input.Message != nil {
				return chatMutedError(restrictions)
			}
			if input.Typing != nil && *input.Typing {
				f := false
				input.Typing = &f
			}
		}
		if input.Station != "" && !remoteStop {
			if member.EffectiveRole() == policy.RoleGuest {
				return httpx.Forbidden
			}
			if restrictions.IsRadioLocked() {
				return radioLockedError
			}
		}
		// Serialize sends across tabs and server instances. Release keeps the timestamps
		// so reopening a tab cannot bypass cooldowns.
		if input.Message != nil || input.Emote != nil {
			if _, err := tx.Exec(ctx, `SELECT 1 FROM shelf.members WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL FOR NO KEY UPDATE`, spaceID, sub); err != nil {
				return err
			}
		}
		if input.Message != nil {
			var recent bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM shelf.presence_leases
				WHERE space_id=$1 AND user_id=$2 AND message_at>now()-interval '3 seconds')`, spaceID, sub).Scan(&recent); err != nil {
				return err
			}
			if recent {
				return errChatLimited
			}
		}
		if input.Emote != nil {
			var recent bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM shelf.presence_leases
				WHERE space_id=$1 AND user_id=$2 AND emote_at>now()-make_interval(secs => $3))`, spaceID, sub, EmoteCooldownSeconds).Scan(&recent); err != nil {
				return err
			}
			if recent {
				return errEmoteLimited
			}
			if input.Emote.Kind == "bonk" {
				if err := validateBonkTarget(ctx, tx, spaceID, input.Pose, input.Emote.TargetUserID); err != nil {
					return err
				}
			}
		}
		// Bounded cleanup of stale leases in this space so expired tabs don't accumulate.
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases
			WHERE ctid IN (
				SELECT ctid FROM shelf.presence_leases
				WHERE space_id = $1 AND expires_at <= now() - interval '2 minutes'
				LIMIT $2
			)`, spaceID, staleCleanupBatchSize); err != nil {
			return err
		}

		// Upsert caller's tab lease with monotonic seq protection against delayed retries.
		tag, err := tx.Exec(ctx, `INSERT INTO shelf.presence_leases
				(space_id, user_id, session_id, membership_joined_at, state, seq, updated_at, expires_at, pose, message, message_at, emote, emote_at, block_targeted_emotes, typing_at)
			VALUES ($1, $2, $3, $4, $5, $6, now(), now() + make_interval(secs => $7), $8, $9, CASE WHEN $9::text IS NOT NULL THEN now() END,
				$10::jsonb, CASE WHEN $10::text IS NOT NULL THEN now() END, COALESCE($11::boolean, false),
				CASE WHEN $13::boolean IS TRUE AND $5='browsing' AND $9::text IS NULL THEN now() END)
			ON CONFLICT (space_id, user_id, session_id) DO UPDATE
			SET membership_joined_at = EXCLUDED.membership_joined_at,
				state = EXCLUDED.state, pose = EXCLUDED.pose,
                connections=CASE
                    WHEN EXCLUDED.pose->>'voice' IS NOT DISTINCT FROM shelf.presence_leases.pose->>'voice'
                        THEN shelf.presence_leases.connections
                    ELSE (SELECT jsonb_object_agg(key, value)
                        FROM jsonb_each(COALESCE(shelf.presence_leases.connections, '{}'::jsonb))
                        WHERE key LIKE 'handoff:%' AND (value->>'expires_at')::timestamptz > now())
                END,
				message = CASE WHEN EXCLUDED.state='reading' THEN NULL
					WHEN EXCLUDED.message IS NOT NULL THEN EXCLUDED.message
					WHEN shelf.presence_leases.message_at>now()-interval '10 seconds' THEN shelf.presence_leases.message END,
				message_at = COALESCE(EXCLUDED.message_at, shelf.presence_leases.message_at),
				typing_at = CASE WHEN EXCLUDED.state='reading' THEN NULL
					WHEN EXCLUDED.message IS NOT NULL THEN NULL
					WHEN $13::boolean IS TRUE THEN now()
					WHEN $13::boolean IS FALSE THEN NULL
					WHEN shelf.presence_leases.typing_at>now()-interval '4 seconds' THEN shelf.presence_leases.typing_at END,
				emote = CASE WHEN EXCLUDED.state='reading' THEN NULL
					WHEN EXCLUDED.emote IS NOT NULL THEN EXCLUDED.emote
					WHEN shelf.presence_leases.emote_at>now()-make_interval(secs => $12) THEN shelf.presence_leases.emote END,
				emote_at = COALESCE(EXCLUDED.emote_at, shelf.presence_leases.emote_at),
				block_targeted_emotes = COALESCE($11::boolean, shelf.presence_leases.block_targeted_emotes),
				seq = EXCLUDED.seq,
				updated_at = now(),
				expires_at = EXCLUDED.expires_at
			WHERE shelf.presence_leases.expires_at > shelf.presence_leases.updated_at
				AND shelf.presence_leases.membership_joined_at = EXCLUDED.membership_joined_at
				AND EXCLUDED.seq > shelf.presence_leases.seq`,
			spaceID, sub, sessionID, member.JoinedAt, input.State, *input.Seq, LeaseTTLSeconds, pose, input.Message, emoteJSON, input.BlockTargetedEmotes, EmoteTTLSeconds, input.Typing)
		if err != nil {
			return err
		}
		if (input.Message != nil || input.Station != "" || len(input.Links) > 0 || input.Emote != nil || input.Handoff != nil || (input.Typing != nil && *input.Typing)) && tag.RowsAffected() == 0 {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "stale_version",
				Message: "Your room session changed. Please retry sending your message.",
			}
		}
		if input.BlockTargetedEmotes != nil && tag.RowsAffected() > 0 {
			if _, err := tx.Exec(ctx, `UPDATE shelf.presence_leases
				SET block_targeted_emotes = $3
				WHERE space_id = $1 AND user_id = $2 AND expires_at > now()`, spaceID, sub, *input.BlockTargetedEmotes); err != nil {
				return err
			}
		}

		if remoteStop {
			// A broadcaster can end their own stream from anywhere, even if a
			// different member has retuned the radio since their last snapshot.
			result, err := tx.Exec(ctx, `UPDATE shelf.room_radio SET host_user=NULL, host_voice=NULL, tuned_at=now()
      WHERE space_id=$1 AND host_user=$2 AND host_voice=$3`, spaceID, sub, input.Pose.Voice)
			if err != nil {
				return err
			}
			if result.RowsAffected() == 0 {
				return httpx.Invalid("station")
			}
		} else if input.Station != "" {
			station := input.Station
			var user, voice *string
			if station == "local" {
				station = "off"
				user = &sub
				voice = &input.Pose.Voice
			}
			_, err = tx.Exec(ctx, `INSERT INTO shelf.room_radio(space_id,station,host_user,host_voice) VALUES($1,$2,$3,$4)
                ON CONFLICT(space_id) DO UPDATE SET station=EXCLUDED.station,host_user=EXCLUDED.host_user,
                host_voice=EXCLUDED.host_voice,tuned_at=now()`, spaceID, station, user, voice)
			if err != nil {
				return err
			}
		}
		// Store only short-lived WebRTC descriptions for opted-in members. A
		// roster query selects the authenticated recipient's own link only.
		if len(input.Links) > 0 {
			raw, err := json.Marshal(input.Links)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE shelf.presence_leases SET connections=
                COALESCE((SELECT jsonb_object_agg(key,value) FROM jsonb_each(COALESCE(connections,'{}'::jsonb))
                  WHERE (key LIKE 'handoff:%' AND (value->>'expires_at')::timestamptz > now())
                     OR (key NOT LIKE 'handoff:%' AND value ? 'link' AND (value->>'sent')::timestamptz > now()-interval '25 seconds')),'{}'::jsonb)
                || COALESCE((SELECT jsonb_object_agg(key,jsonb_build_object('link',value,'sent',now()))
                  FROM jsonb_each($4::jsonb)
                  WHERE EXISTS(SELECT 1 FROM shelf.presence_leases dest
                    JOIN shelf.members m USING(space_id,user_id)
                    WHERE dest.space_id=$1 AND dest.user_id=key AND dest.expires_at>now()
                    AND dest.membership_joined_at=m.joined_at AND m.left_at IS NULL
                    AND dest.pose->>'voice'=value->>'to')),'{}'::jsonb)
                WHERE space_id=$1 AND user_id=$2 AND session_id=$3`, spaceID, sub, sessionID, string(raw))
			if err != nil {
				return err
			}
		}
		if input.Handoff != nil {
			if err := applyHandoff(ctx, tx, spaceID, sub, sessionID, input.Handoff); err != nil {
				return err
			}
		}
		// Cap active sessions per user in this space (keep newest N sessions).
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases
			WHERE space_id = $1 AND user_id = $2
				AND session_id IN (
					SELECT session_id FROM shelf.presence_leases
					WHERE space_id = $1 AND user_id = $2 AND expires_at > now()
					ORDER BY COALESCE(message_at > now() - interval '3 seconds', false) DESC,
						(COALESCE(pose->>'mic', 'false') = 'true') DESC,
						(COALESCE(pose->>'camera', 'false') = 'true') DESC,
						updated_at DESC, session_id DESC
					OFFSET $3
				)`, spaceID, sub, maxSessionsPerUser); err != nil {
			return err
		}

		snap, err = queryRoster(ctx, tx, spaceID, sub)
		return err
	})
	if errors.Is(err, errChatLimited) || errors.Is(err, errEmoteLimited) {
		httpx.WriteRateLimited(w, req, EmoteCooldownSeconds)
		return
	}
	if errors.Is(err, errHandoffUnavailable) {
		httpx.WriteError(w, req, &httpx.Error{
			Status:  http.StatusConflict,
			Code:    "handoff_unavailable",
			Message: "That reader or book is no longer available.",
		})
		return
	}
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
}

func applyHandoff(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, sub, sessionID string, h *HandoffRequest) error {
	handoffKey := handoffKeyPrefix + h.To
	peerKey := handoffKeyPrefix + sub
	bookIDStr := h.BookID.String()
	ttl := HandoffResultTTLSeconds

	switch h.Status {
	case "offer":
		var available bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM shelf.books b
			WHERE b.id = $1::uuid AND b.space_id = $2::uuid AND b.deleted_at IS NULL
		) AND EXISTS(
			SELECT 1 FROM shelf.presence_leases dest
			JOIN shelf.members m USING (space_id, user_id)
			WHERE dest.space_id = $2::uuid AND dest.user_id = $3::text
				AND dest.expires_at > now() AND dest.membership_joined_at = m.joined_at
				AND m.left_at IS NULL
		)`, *h.BookID, spaceID, h.To).Scan(&available); err != nil {
			return err
		}
		if !available {
			return errHandoffUnavailable
		}
		ttl = HandoffTTLSeconds

	case "accepted", "declined":
		if h.Status == "accepted" {
			var bookActive bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(
				SELECT 1 FROM shelf.books b
				WHERE b.id = $1::uuid AND b.space_id = $2::uuid AND b.deleted_at IS NULL
			)`, *h.BookID, spaceID).Scan(&bookActive); err != nil {
				return err
			}
			if !bookActive {
				return errHandoffUnavailable
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.presence_leases l
			SET connections = NULLIF(l.connections - $4::text, '{}'::jsonb)
			FROM shelf.members m
			WHERE l.space_id = $1::uuid
				AND l.user_id = $2::text
				AND m.space_id = l.space_id
				AND m.user_id = l.user_id
				AND m.left_at IS NULL
				AND l.membership_joined_at = m.joined_at
				AND l.expires_at > now()
				AND l.connections->$4::text->>'id' = $3::text
				AND l.connections->$4::text->>'status' = 'offer'
				AND l.connections->$4::text->>'book_id' = $5::text
				AND (l.connections->$4::text->>'expires_at')::timestamptz > now()`,
			spaceID, h.To, h.ID, peerKey, bookIDStr)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errHandoffUnavailable
		}

	case "cancelled":
		tag, err := tx.Exec(ctx, `UPDATE shelf.presence_leases l
			SET connections = NULLIF(l.connections - $4::text, '{}'::jsonb)
			WHERE l.space_id = $1::uuid
				AND l.user_id = $2::text
				AND l.expires_at > now()
				AND l.connections->$4::text->>'id' = $3::text
				AND l.connections->$4::text->>'status' = 'offer'
				AND l.connections->$4::text->>'book_id' = $5::text
				AND (l.connections->$4::text->>'expires_at')::timestamptz > now()`,
			spaceID, sub, h.ID, handoffKey, bookIDStr)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errHandoffUnavailable
		}
		var recipientLive bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(
			SELECT 1 FROM shelf.presence_leases dest
			JOIN shelf.members m USING (space_id, user_id)
			WHERE dest.space_id = $1::uuid AND dest.user_id = $2::text
				AND dest.expires_at > now() AND dest.membership_joined_at = m.joined_at
				AND m.left_at IS NULL
		)`, spaceID, h.To).Scan(&recipientLive); err != nil {
			return err
		}
		if !recipientLive {
			return nil
		}
	}

	_, err := tx.Exec(ctx, `UPDATE shelf.presence_leases
		SET connections =
			COALESCE((
				SELECT jsonb_object_agg(key, value)
				FROM jsonb_each(COALESCE(connections, '{}'::jsonb))
				WHERE key NOT LIKE 'handoff:%' AND value ? 'link'
					AND (value->>'sent')::timestamptz > now() - interval '25 seconds'
			), '{}'::jsonb)
			|| COALESCE((
				SELECT jsonb_object_agg(key, value)
				FROM (
					SELECT key, value
					FROM jsonb_each(COALESCE(connections, '{}'::jsonb))
					WHERE key LIKE 'handoff:%'
						AND key <> $4::text
						AND (value->>'expires_at')::timestamptz > now()
					ORDER BY (value->>'sent_at')::timestamptz DESC
					LIMIT $9::int
				) kept
			), '{}'::jsonb)
			|| jsonb_build_object(
				$4::text,
				jsonb_build_object(
					'id', $5::text,
					'from', $2::text,
					'to', $6::text,
					'book_id', $7::text,
					'status', $8::text,
					'sent_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
					'expires_at', to_char((now() + make_interval(secs => $10::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
				)
			)
		WHERE space_id = $1::uuid AND user_id = $2::text AND session_id = $3::text`,
		spaceID, sub, sessionID, handoffKey, h.ID, h.To, bookIDStr, h.Status, maxHandoffsPerLease-1, ttl)
	return err
}

func (r routes) release(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sessionID := req.PathValue("sessionId")
	if !validSessionID(sessionID) {
		httpx.WriteError(w, req, httpx.Invalid("sessionId"))
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		// Retain an expired marker beyond the tab request timeout. This also
		// fences the initial PUT when release reaches the server first.
		_, err = tx.Exec(ctx, `INSERT INTO shelf.presence_leases
			(space_id, user_id, session_id, membership_joined_at, state, seq, updated_at, expires_at)
			VALUES ($1, $2, $3, $4, 'browsing', 0, now(), now())
			ON CONFLICT (space_id,user_id,session_id) DO UPDATE
			SET state = 'browsing', pose=NULL, connections=NULL, message=NULL, typing_at=NULL, emote=NULL, updated_at = now(), expires_at = now()`,
			spaceID, sub, sessionID, member.JoinedAt)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
