package study

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	maxLabelRunes    = 120
	defaultListLimit = 25
	maxListLimit     = 100
)

var errActiveSessionExists = &httpx.Error{
	Status:  http.StatusConflict,
	Code:    "active_session_exists",
	Message: "An active study session is already in progress.",
}

type Session struct {
	SprintID           *uuid.UUID `json:"sprint_id,omitempty"`
	SprintEndsAt       *time.Time `json:"sprint_ends_at,omitempty"`
	ID                 uuid.UUID  `json:"id"`
	UserID             string     `json:"user_id"`
	SpaceID            *uuid.UUID `json:"space_id"`
	BookID             *uuid.UUID `json:"book_id"`
	Label              string     `json:"label"`
	Status             string     `json:"status"`
	AccumulatedSeconds int64      `json:"accumulated_seconds"`
	ElapsedSeconds     int64      `json:"elapsed_seconds"`
	LastResumedAt      *time.Time `json:"last_resumed_at"`
	CreatedAt          time.Time  `json:"created_at"`
	UpdatedAt          time.Time  `json:"updated_at"`
}

type ActiveResponse struct {
	Session        *Session `json:"session"`
	ShareStudyTime bool     `json:"share_study_time"`
}

type SessionsResponse struct {
	Sessions []Session `json:"sessions"`
}

type PrivacyResponse struct {
	ShareStudyTime bool `json:"share_study_time"`
}

type LeaderboardEntry struct {
	UserID       string  `json:"user_id"`
	DisplayName  string  `json:"display_name"`
	AvatarURL    *string `json:"avatar_url"`
	TotalSeconds int64   `json:"total_seconds"`
	Rank         int     `json:"rank"`
}

type LeaderboardResponse struct {
	Period        string             `json:"period"`
	Entries       []LeaderboardEntry `json:"entries"`
	ViewerOptedIn bool               `json:"viewer_opted_in"`
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	r.registerGroup(mux)
	mux.HandleFunc("GET /api/v1/study/active", r.active)
	mux.HandleFunc("GET /api/v1/study/sessions", r.listSessions)
	mux.HandleFunc("POST /api/v1/study/sessions", r.startSession)
	mux.HandleFunc("POST /api/v1/study/sessions/{id}/pause", r.pauseSession)
	mux.HandleFunc("POST /api/v1/study/sessions/{id}/resume", r.resumeSession)
	mux.HandleFunc("POST /api/v1/study/sessions/{id}/finish", r.finishSession)
	mux.HandleFunc("DELETE /api/v1/study/sessions/{id}", r.deleteSession)
	mux.HandleFunc("PATCH /api/v1/study/privacy", r.updatePrivacy)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/study-leaderboard", r.leaderboard)
}

func (r routes) active(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	resp := ActiveResponse{ShareStudyTime: false}
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var share bool
		if err := tx.QueryRow(ctx, `SELECT share_study_time FROM shelf.profiles WHERE id = $1`, sub).Scan(&share); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Unavailable
			}
			return err
		}
		resp.ShareStudyTime = share

		var s Session
		err := tx.QueryRow(ctx, `
			SELECT id, user_id, space_id, book_id, label, status,
			       accumulated_seconds,
			       CASE
			         WHEN status = 'running' AND last_resumed_at IS NOT NULL
			           THEN accumulated_seconds + GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - last_resumed_at))))::bigint
			         ELSE accumulated_seconds
			       END AS elapsed_seconds,
			       last_resumed_at, created_at, updated_at, sprint_id, sprint_ends_at
			FROM shelf.study_sessions
			WHERE user_id = $1 AND status IN ('running', 'paused') AND (sprint_ends_at IS NULL OR sprint_ends_at>now())
			LIMIT 1`, sub).Scan(
			&s.ID, &s.UserID, &s.SpaceID, &s.BookID, &s.Label, &s.Status,
			&s.AccumulatedSeconds, &s.ElapsedSeconds, &s.LastResumedAt, &s.CreatedAt, &s.UpdatedAt, &s.SprintID, &s.SprintEndsAt,
		)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		resp.Session = &s
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (r routes) listSessions(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	limit := defaultListLimit
	if raw := req.URL.Query().Get("limit"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > maxListLimit {
			httpx.WriteError(w, req, httpx.Invalid("limit"))
			return
		}
		limit = v
	}

	sessions := []Session{}
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, user_id, space_id, book_id, label, 'completed',
			       accumulated_seconds, accumulated_seconds AS elapsed_seconds,
			       NULL::timestamptz, created_at, updated_at
			FROM shelf.completed_study
			WHERE user_id = $1
			ORDER BY updated_at DESC, created_at DESC
			LIMIT $2`, sub, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s Session
			if err := rows.Scan(
				&s.ID, &s.UserID, &s.SpaceID, &s.BookID, &s.Label, &s.Status,
				&s.AccumulatedSeconds, &s.ElapsedSeconds, &s.LastResumedAt, &s.CreatedAt, &s.UpdatedAt,
			); err != nil {
				return err
			}
			sessions = append(sessions, s)
		}
		return rows.Err()
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, SessionsResponse{Sessions: sessions})
}

func (r routes) startSession(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	var body struct {
		Label   string     `json:"label"`
		SpaceID *uuid.UUID `json:"space_id"`
		BookID  *uuid.UUID `json:"book_id"`
	}
	if err := httpx.DecodeJSON(w, req, &body); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	label := strings.TrimSpace(body.Label)
	if strings.ContainsRune(label, 0) || !utf8.ValidString(label) || utf8.RuneCountInString(label) > maxLabelRunes {
		httpx.WriteError(w, req, httpx.Invalid("label"))
		return
	}

	var created Session
	err := r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if err := auth.RequireProfile(ctx, tx, sub); err != nil {
			return err
		}
		if err := settleSprint(ctx, tx, sub); err != nil {
			return err
		}
		spaceID := body.SpaceID
		if spaceID != nil {
			if _, err := policy.Require(ctx, tx, *spaceID, sub, policy.Membership); err != nil {
				return err
			}
		}
		if body.BookID != nil {
			var bookSpaceID uuid.UUID
			err := tx.QueryRow(ctx, `SELECT space_id FROM shelf.books WHERE id = $1 AND active AND ($2::uuid IS NULL OR space_id = $2)`, *body.BookID, spaceID).Scan(&bookSpaceID)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return httpx.Unavailable
				}
				return err
			}
			if spaceID == nil {
				if _, err := policy.Require(ctx, tx, bookSpaceID, sub, policy.Membership); err != nil {
					return err
				}
				spaceID = &bookSpaceID
			}
		}

		err := tx.QueryRow(ctx, `
			INSERT INTO shelf.study_sessions (user_id, space_id, book_id, label, status, accumulated_seconds, last_resumed_at)
			VALUES ($1, $2, $3, $4, 'running', 0, NOW())
			RETURNING id, user_id, space_id, book_id, label, status, accumulated_seconds, accumulated_seconds AS elapsed_seconds, last_resumed_at, created_at, updated_at`,
			sub, spaceID, body.BookID, label,
		).Scan(
			&created.ID, &created.UserID, &created.SpaceID, &created.BookID, &created.Label, &created.Status,
			&created.AccumulatedSeconds, &created.ElapsedSeconds, &created.LastResumedAt, &created.CreatedAt, &created.UpdatedAt,
		)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				return errActiveSessionExists
			}
			return err
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (r routes) pauseSession(w http.ResponseWriter, req *http.Request) {
	sessionID, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var updated Session
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var status string
		var sprint bool
		if err := tx.QueryRow(ctx, `SELECT status,sprint_id IS NOT NULL FROM shelf.study_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, sessionID, sub).Scan(&status, &sprint); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Unavailable
			}
			return err
		}
		if sprint {
			return &httpx.Error{Status: http.StatusConflict, Code: "stale_version", Message: "A shared sprint cannot be paused. Finish to leave early."}
		}
		if status != "running" {
			return &httpx.Error{Status: http.StatusConflict, Code: "stale_version", Message: "Study session is not currently running."}
		}
		return tx.QueryRow(ctx, `
			UPDATE shelf.study_sessions
			SET status = 'paused',
			    accumulated_seconds = accumulated_seconds + GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - last_resumed_at))))::bigint,
			    last_resumed_at = NULL,
			    updated_at = NOW()
			WHERE id = $1 AND user_id = $2
			RETURNING id, user_id, space_id, book_id, label, status, accumulated_seconds, accumulated_seconds AS elapsed_seconds, last_resumed_at, created_at, updated_at`,
			sessionID, sub,
		).Scan(
			&updated.ID, &updated.UserID, &updated.SpaceID, &updated.BookID, &updated.Label, &updated.Status,
			&updated.AccumulatedSeconds, &updated.ElapsedSeconds, &updated.LastResumedAt, &updated.CreatedAt, &updated.UpdatedAt,
		)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) resumeSession(w http.ResponseWriter, req *http.Request) {
	sessionID, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var updated Session
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM shelf.study_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, sessionID, sub).Scan(&status); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Unavailable
			}
			return err
		}
		if status != "paused" {
			return &httpx.Error{Status: http.StatusConflict, Code: "stale_version", Message: "Study session is not currently paused."}
		}
		return tx.QueryRow(ctx, `
			UPDATE shelf.study_sessions
			SET status = 'running',
			    last_resumed_at = NOW(),
			    updated_at = NOW()
			WHERE id = $1 AND user_id = $2
			RETURNING id, user_id, space_id, book_id, label, status, accumulated_seconds, accumulated_seconds AS elapsed_seconds, last_resumed_at, created_at, updated_at`,
			sessionID, sub,
		).Scan(
			&updated.ID, &updated.UserID, &updated.SpaceID, &updated.BookID, &updated.Label, &updated.Status,
			&updated.AccumulatedSeconds, &updated.ElapsedSeconds, &updated.LastResumedAt, &updated.CreatedAt, &updated.UpdatedAt,
		)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) finishSession(w http.ResponseWriter, req *http.Request) {
	sessionID, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var updated Session
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM shelf.study_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, sessionID, sub).Scan(&status); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Unavailable
			}
			return err
		}
		if status == "completed" {
			return &httpx.Error{Status: http.StatusConflict, Code: "stale_version", Message: "Study session is already completed."}
		}
		return tx.QueryRow(ctx, `
			UPDATE shelf.study_sessions
			SET status = 'completed',
			    accumulated_seconds = CASE
			      WHEN status = 'running' AND last_resumed_at IS NOT NULL
			        THEN accumulated_seconds + GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (least(NOW(), sprint_ends_at) - last_resumed_at))))::bigint
			      ELSE accumulated_seconds
			    END,
			    last_resumed_at = NULL,
			    updated_at = least(NOW(), sprint_ends_at)
			WHERE id = $1 AND user_id = $2
			RETURNING id, user_id, space_id, book_id, label, status, accumulated_seconds, accumulated_seconds AS elapsed_seconds, last_resumed_at, created_at, updated_at`,
			sessionID, sub,
		).Scan(
			&updated.ID, &updated.UserID, &updated.SpaceID, &updated.BookID, &updated.Label, &updated.Status,
			&updated.AccumulatedSeconds, &updated.ElapsedSeconds, &updated.LastResumedAt, &updated.CreatedAt, &updated.UpdatedAt,
		)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) deleteSession(w http.ResponseWriter, req *http.Request) {
	sessionID, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM shelf.study_sessions WHERE id = $1 AND user_id = $2`, sessionID, sub)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.Unavailable
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) updatePrivacy(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	var body struct {
		ShareStudyTime *bool `json:"share_study_time"`
	}
	if err := httpx.DecodeJSON(w, req, &body); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if body.ShareStudyTime == nil {
		httpx.WriteError(w, req, httpx.Invalid("share_study_time"))
		return
	}
	var updated bool
	err := r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `UPDATE shelf.profiles SET share_study_time = $1 WHERE id = $2 RETURNING share_study_time`, *body.ShareStudyTime, sub).Scan(&updated)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.Unavailable
		}
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, PrivacyResponse{ShareStudyTime: updated})
}

func (r routes) leaderboard(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	period := req.URL.Query().Get("period")
	if period == "" {
		period = "all"
	}
	var since *time.Time
	switch period {
	case "all":
	case "week":
		t := time.Now().UTC().Add(-7 * 24 * time.Hour)
		since = &t
	default:
		httpx.WriteError(w, req, httpx.Invalid("period"))
		return
	}

	sub := auth.Subject(req.Context())
	resp := LeaderboardResponse{
		Period:  period,
		Entries: []LeaderboardEntry{},
	}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT share_study_time FROM shelf.profiles WHERE id = $1`, sub).Scan(&resp.ViewerOptedIn); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Unavailable
			}
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT p.id, p.display_name, p.avatar_url,
			       COALESCE(SUM(ss.accumulated_seconds), 0)::bigint AS total_seconds
			FROM shelf.members m
			JOIN shelf.profiles p ON p.id = m.user_id
			LEFT JOIN shelf.completed_study ss
			  ON ss.user_id = m.user_id
			 AND ss.space_id = $1
			 AND ($2::timestamptz IS NULL OR ss.updated_at >= $2)
			WHERE m.space_id = $1
			  AND m.left_at IS NULL
			  AND p.share_study_time = true
			GROUP BY p.id, p.display_name, p.avatar_url
			ORDER BY total_seconds DESC, p.display_name ASC, p.id ASC`,
			spaceID, since,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		rank := 1
		for rows.Next() {
			var entry LeaderboardEntry
			if err := rows.Scan(&entry.UserID, &entry.DisplayName, &entry.AvatarURL, &entry.TotalSeconds); err != nil {
				return err
			}
			entry.Rank = rank
			rank++
			resp.Entries = append(resp.Entries, entry)
		}
		return rows.Err()
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}
