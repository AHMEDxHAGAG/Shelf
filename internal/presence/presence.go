package presence

import (
	"context"
	"net/http"
	"regexp"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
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

type Entry struct {
	UserID string `json:"user_id"`
	State  string `json:"state"`
	Slot   *int   `json:"slot"`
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
	rows, err := q.Query(ctx, `SELECT
			m.user_id,
			CASE WHEN BOOL_OR(l.state = 'reading') THEN 'reading' ELSE 'browsing' END AS state,
			m.room_slot
		FROM shelf.presence_leases l
		JOIN shelf.members m
			ON m.space_id = l.space_id
			AND m.user_id = l.user_id
		WHERE l.space_id = $1
			AND m.left_at IS NULL
			AND l.membership_joined_at = m.joined_at
			AND l.expires_at > now()
		GROUP BY m.user_id, m.room_slot
		ORDER BY m.room_slot NULLS LAST, m.user_id`, spaceID)
	if err != nil {
		return Snapshot{}, err
	}
	entries, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		err := row.Scan(&e.UserID, &e.State, &e.Slot)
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
		State string `json:"state"`
		Seq   *int64 `json:"seq"`
	}
	if err := httpx.DecodeJSONLimit(w, req, &input, maxBodyBytes); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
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

	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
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
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.presence_leases
				(space_id, user_id, session_id, membership_joined_at, state, seq, updated_at, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, now(), now() + make_interval(secs => $7))
			ON CONFLICT (space_id, user_id, session_id) DO UPDATE
			SET membership_joined_at = EXCLUDED.membership_joined_at,
				state = EXCLUDED.state,
				seq = EXCLUDED.seq,
				updated_at = now(),
				expires_at = EXCLUDED.expires_at
			WHERE shelf.presence_leases.expires_at > shelf.presence_leases.updated_at
				AND shelf.presence_leases.membership_joined_at = EXCLUDED.membership_joined_at
				AND EXCLUDED.seq > shelf.presence_leases.seq`,
			spaceID, sub, sessionID, member.JoinedAt, input.State, *input.Seq, LeaseTTLSeconds); err != nil {
			return err
		}

		// Cap active sessions per user in this space (keep newest N sessions).
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.presence_leases
			WHERE space_id = $1 AND user_id = $2
				AND session_id IN (
					SELECT session_id FROM shelf.presence_leases
					WHERE space_id = $1 AND user_id = $2 AND expires_at > now()
					ORDER BY updated_at DESC, session_id DESC
					OFFSET $3
				)`, spaceID, sub, maxSessionsPerUser); err != nil {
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
			SET state = 'browsing', updated_at = now(), expires_at = now()`,
			spaceID, sub, sessionID, member.JoinedAt)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
