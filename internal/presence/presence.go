package presence

import (
	"context"
	"encoding/json"
	"errors"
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
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	LeaseTTLSeconds       = 45
	maxBodyBytes          = 2 << 10
	maxSessionsPerUser    = 8
	staleCleanupBatchSize = 100
)

var sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

type Pose struct {
	X        *float64 `json:"x"`
	Z        *float64 `json:"z"`
	Yaw      *float64 `json:"yaw"`
	Zone     string   `json:"zone"`
	Seat     *int     `json:"seat,omitempty"`
	Stair    *float64 `json:"stair,omitempty"`
	Carrying bool     `json:"carrying,omitempty"`
}

func (p *Pose) valid() bool {
	if p == nil {
		return true
	}
	if p.X == nil || p.Z == nil || p.Yaw == nil || *p.X < 0 || *p.X > 18.8 || *p.Yaw < -3.142 || *p.Yaw > 3.142 {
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
		*p.Z >= 0 && *p.Z <= 13.2 && (p.Seat == nil || *p.Seat >= 0 && *p.Seat < 20 || *p.Seat >= 32 && *p.Seat < spaces.MaxSpaceMembers)
}

func validMessage(s string, state string) bool {
	return state == "browsing" && strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 160 && strings.IndexFunc(s, unicode.IsControl) < 0
}

var errChatLimited = errors.New("room chat cooldown")

type Entry struct {
	Pose         *Pose      `json:"pose,omitempty"`
	Message      *string    `json:"message,omitempty"`
	MessageUntil *time.Time `json:"message_until,omitempty"`
	UserID       string     `json:"user_id"`
	State        string     `json:"state"`
	Slot         *int       `json:"slot"`
}

type Snapshot struct {
	ServerTime      time.Time `json:"server_time"`
	LeaseTTLSeconds int       `json:"lease_ttl_seconds"`
	Members         []Entry   `json:"members"`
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

func queryRoster(ctx context.Context, q db.Queryer, spaceID uuid.UUID) (Snapshot, error) {
	var serverNow time.Time
	if err := q.QueryRow(ctx, "SELECT now()").Scan(&serverNow); err != nil {
		return Snapshot{}, err
	}
	rows, err := q.Query(ctx, `WITH active AS (
		SELECT m.user_id, m.room_slot, l.state, l.pose,
			first_value(l.message) OVER bubble AS message,
			first_value(l.message_at) OVER bubble AS sent,
			row_number() OVER (
				PARTITION BY m.user_id
				ORDER BY (l.state='reading') DESC, l.updated_at DESC, l.session_id
			) AS priority
		FROM shelf.presence_leases l
		JOIN shelf.members m ON m.space_id=l.space_id AND m.user_id=l.user_id
		WHERE l.space_id=$1 AND m.left_at IS NULL
			AND l.membership_joined_at=m.joined_at AND l.expires_at>now()
		WINDOW bubble AS (PARTITION BY m.user_id ORDER BY l.message_at DESC NULLS LAST)
	)
	SELECT user_id, state, room_slot, pose,
		CASE WHEN state='browsing' AND sent>now()-interval '10 seconds' THEN message END,
		CASE WHEN state='browsing' AND sent>now()-interval '10 seconds' AND message IS NOT NULL
			THEN sent+interval '10 seconds' END
	FROM active WHERE priority=1
	ORDER BY room_slot NULLS LAST, user_id`, spaceID)
	if err != nil {
		return Snapshot{}, err
	}
	entries, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		err := row.Scan(&e.UserID, &e.State, &e.Slot, &e.Pose, &e.Message, &e.MessageUntil)
		return e, err
	})
	if err != nil {
		return Snapshot{}, err
	}
	if entries == nil {
		entries = []Entry{}
	}
	return Snapshot{
		ServerTime:      serverNow.UTC(),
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
		snap, err = queryRoster(ctx, tx, spaceID)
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
		Pose    *Pose   `json:"pose"`
		Message *string `json:"message"`
		State   string  `json:"state"`
		Seq     *int64  `json:"seq"`
	}
	if err := httpx.DecodeJSONLimit(w, req, &input, maxBodyBytes); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	if !input.Pose.valid() {
		invalid = append(invalid, "pose")
	}
	if input.Message != nil && !validMessage(*input.Message, input.State) {
		invalid = append(invalid, "message")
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
	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		// Serialize sends across tabs and server instances. Release keeps the timestamp
		// so reopening a tab cannot bypass the cooldown.
		if input.Message != nil {
			if _, err := tx.Exec(ctx, `SELECT 1 FROM shelf.members WHERE space_id=$1 AND user_id=$2 AND left_at IS NULL FOR NO KEY UPDATE`, spaceID, sub); err != nil {
				return err
			}
			var recent bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM shelf.presence_leases
				WHERE space_id=$1 AND user_id=$2 AND message_at>now()-interval '3 seconds')`, spaceID, sub).Scan(&recent); err != nil {
				return err
			}
			if recent {
				return errChatLimited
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
				(space_id, user_id, session_id, membership_joined_at, state, seq, updated_at, expires_at, pose, message, message_at)
			VALUES ($1, $2, $3, $4, $5, $6, now(), now() + make_interval(secs => $7), $8, $9, CASE WHEN $9::text IS NOT NULL THEN now() END)
			ON CONFLICT (space_id, user_id, session_id) DO UPDATE
			SET membership_joined_at = EXCLUDED.membership_joined_at,
				state = EXCLUDED.state, pose = EXCLUDED.pose,
				message = CASE WHEN EXCLUDED.state='reading' THEN NULL
					WHEN EXCLUDED.message IS NOT NULL THEN EXCLUDED.message
					WHEN shelf.presence_leases.message_at>now()-interval '10 seconds' THEN shelf.presence_leases.message END,
				message_at = COALESCE(EXCLUDED.message_at, shelf.presence_leases.message_at),
				seq = EXCLUDED.seq,
				updated_at = now(),
				expires_at = EXCLUDED.expires_at
			WHERE shelf.presence_leases.expires_at > shelf.presence_leases.updated_at
				AND shelf.presence_leases.membership_joined_at = EXCLUDED.membership_joined_at
				AND EXCLUDED.seq > shelf.presence_leases.seq`,
			spaceID, sub, sessionID, member.JoinedAt, input.State, *input.Seq, LeaseTTLSeconds, pose, input.Message)
		if err != nil {
			return err
		}
		if input.Message != nil && tag.RowsAffected() == 0 {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "stale_version",
				Message: "Your room session changed. Please retry sending your message.",
			}
		}

		// Cap active sessions per user in this space (keep newest N sessions).
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases
			WHERE space_id = $1 AND user_id = $2
				AND session_id IN (
					SELECT session_id FROM shelf.presence_leases
					WHERE space_id = $1 AND user_id = $2 AND expires_at > now()
					ORDER BY COALESCE(message_at > now() - interval '3 seconds', false) DESC,
						updated_at DESC, session_id DESC
					OFFSET $3
				)`, spaceID, sub, maxSessionsPerUser); err != nil {
			return err
		}

		snap, err = queryRoster(ctx, tx, spaceID)
		return err
	})
	if errors.Is(err, errChatLimited) {
		httpx.WriteRateLimited(w, req, 3)
		return
	}
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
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
			SET state = 'browsing', pose=NULL, message=NULL, updated_at = now(), expires_at = now()`,
			spaceID, sub, sessionID, member.JoinedAt)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
