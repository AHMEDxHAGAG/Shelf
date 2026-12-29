package study

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type roomSprint struct {
	ID         uuid.UUID `json:"id"`
	FocusUntil time.Time `json:"focus_until"`
	BreakUntil time.Time `json:"break_until"`
	Joined     bool      `json:"joined"`
}

type clubDetails struct {
	BookID   uuid.UUID `json:"book_id"`
	Chapter  string    `json:"chapter"`
	Agenda   string    `json:"agenda"`
	StartsAt time.Time `json:"starts_at"`
	Weekly   bool      `json:"weekly"`
}

type clubSession struct {
	clubDetails
	ID        uuid.UUID `json:"id"`
	Title     string    `json:"title"`
	Going     int       `json:"going"`
	Attending bool      `json:"attending"`
}

type studyRoom struct {
	ServerTime  time.Time     `json:"server_time"`
	CanSchedule bool          `json:"can_schedule"`
	Sprint      *roomSprint   `json:"sprint"`
	Sessions    []clubSession `json:"sessions"`
}

func (r routes) registerGroup(mux policy.Registrar) {
	const room = "/api/v1/spaces/{spaceId}/study-room"
	mux.HandleFunc("GET "+room, r.getRoom)
	mux.HandleFunc("POST "+room+"/sprint", r.sprint)
	mux.HandleFunc("POST "+room+"/sessions", r.saveClub)
	mux.HandleFunc("PUT "+room+"/sessions/{id}", r.saveClub)
	mux.HandleFunc("DELETE "+room+"/sessions/{id}", r.cancelClub)
	mux.HandleFunc("PUT "+room+"/sessions/{id}/rsvp", r.rsvp)
}

// The first meeting fixes the weekly UTC slot. RSVPs apply to the series.
func nextMeeting(start, now time.Time) time.Time {
	const week = 7 * 24 * time.Hour
	if now.Before(start) {
		return start
	}
	return start.Add((now.Sub(start)/week + 1) * week)
}

func (r routes) getRoom(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	room := studyRoom{Sessions: []clubSession{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, id, sub, req)
		if err != nil {
			return err
		}
		room.CanSchedule = member.Owner || member.Flags.Edit
		var sprint roomSprint
		err = tx.QueryRow(ctx, `
			SELECT s.id,s.focus_until,s.break_until,
				EXISTS (SELECT 1 FROM shelf.study_sessions a
					WHERE a.user_id=$2 AND a.sprint_id=s.id AND a.status='running')
			FROM shelf.room_sprints s WHERE s.space_id=$1 AND s.break_until>now()`, id, sub).
			Scan(&sprint.ID, &sprint.FocusUntil, &sprint.BreakUntil, &sprint.Joined)
		if err == nil {
			room.Sprint = &sprint
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT c.id,c.book_id,b.title,c.chapter,c.agenda,c.starts_at,c.weekly,
				count(m.user_id),count(m.user_id) FILTER (WHERE m.user_id=$2)>0
			FROM shelf.club_sessions c JOIN shelf.books b ON b.id=c.book_id AND b.space_id=c.space_id AND b.active
			LEFT JOIN shelf.club_rsvps a ON a.session_id=c.id
			LEFT JOIN shelf.members m ON m.space_id=c.space_id AND m.user_id=a.user_id AND m.left_at IS NULL
			WHERE c.space_id=$1 AND (c.weekly OR c.starts_at>now())
			GROUP BY c.id,b.title`, id, sub)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var meeting clubSession
			if err := rows.Scan(&meeting.ID, &meeting.BookID, &meeting.Title, &meeting.Chapter, &meeting.Agenda, &meeting.StartsAt, &meeting.Weekly, &meeting.Going, &meeting.Attending); err != nil {
				return err
			}
			room.Sessions = append(room.Sessions, meeting)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&room.ServerTime)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	for i := range room.Sessions {
		meeting := &room.Sessions[i]
		if meeting.Weekly {
			meeting.StartsAt = nextMeeting(meeting.StartsAt, room.ServerTime)
		}
	}
	sort.Slice(room.Sessions, func(i, j int) bool { return room.Sessions[i].StartsAt.Before(room.Sessions[j].StartsAt) })
	w.Header().Set("Cache-Control", "private, no-store")
	httpx.JSON(w, http.StatusOK, room)
}

type roomWrite func(context.Context, pgx.Tx, uuid.UUID, string) error

func (r routes) changeRoom(w http.ResponseWriter, req *http.Request, write roomWrite) {
	id, err := httpx.PathUUID(req, "spaceId")
	if err == nil {
		sub := auth.Subject(req.Context())
		err = r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
			if _, err := policy.RequireRoute(ctx, tx, id, sub, req); err != nil {
				return err
			}
			return write(ctx, tx, id, sub)
		})
	}
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Reclaim the single-active-session slot. The view already exposes the earned
// seconds, so settling after an offline interval cannot credit the break.
func settleSprint(ctx context.Context, tx pgx.Tx, sub string) error {
	_, err := tx.Exec(ctx, `
		UPDATE shelf.study_sessions
		SET status='completed',updated_at=sprint_ends_at,last_resumed_at=NULL,
			accumulated_seconds=greatest(0,floor(extract(epoch FROM (sprint_ends_at-last_resumed_at))))::bigint
		WHERE user_id=$1 AND status='running' AND sprint_ends_at<=now()`, sub)
	return err
}

func (r routes) sprint(w http.ResponseWriter, req *http.Request) {
	var input struct {
		Minutes  int        `json:"minutes"`
		SprintID *uuid.UUID `json:"sprint_id"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.SprintID == nil && input.Minutes != 25 && input.Minutes != 50 || input.SprintID != nil && input.Minutes != 0 {
		httpx.WriteError(w, req, httpx.Invalid("minutes"))
		return
	}
	r.changeRoom(w, req, func(ctx context.Context, tx pgx.Tx, id uuid.UUID, sub string) error {
		if err := settleSprint(ctx, tx, sub); err != nil {
			return err
		}
		var sprintID uuid.UUID
		var clockEnd time.Time
		var err error
		if input.SprintID != nil {
			err = tx.QueryRow(ctx, `
				SELECT id,focus_until FROM shelf.room_sprints
				WHERE space_id=$1 AND id=$2 AND focus_until>clock_timestamp()`, id, *input.SprintID).Scan(&sprintID, &clockEnd)
		} else {
			err = tx.QueryRow(ctx, `
				INSERT INTO shelf.room_sprints(space_id,focus_until,break_until)
				VALUES($1, now()+$2::int*interval '1 minute', now()+$3::int*interval '1 minute')
				ON CONFLICT(space_id) DO UPDATE SET id=excluded.id,focus_until=excluded.focus_until,break_until=excluded.break_until
				WHERE shelf.room_sprints.break_until<=now()
				RETURNING id,focus_until`, id, input.Minutes, input.Minutes+input.Minutes/5).Scan(&sprintID, &clockEnd)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return &httpx.Error{Status: 409, Code: "stale_version", Message: "The room clock changed. Check the current sprint."}
		}
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO shelf.study_sessions(user_id,space_id,label,status,last_resumed_at,sprint_id,sprint_ends_at)
			VALUES($1,$2,'Room sprint','running',CASE WHEN $5 THEN now() ELSE clock_timestamp() END,$3,$4)`, sub, id, sprintID, clockEnd, input.SprintID == nil)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return errActiveSessionExists
		}
		return err
	})
}

func (r routes) saveClub(w http.ResponseWriter, req *http.Request) {
	var input clubDetails
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	input.Chapter = strings.TrimSpace(input.Chapter)
	input.Agenda = strings.TrimSpace(input.Agenda)
	switch {
	case input.BookID == uuid.Nil:
		httpx.WriteError(w, req, httpx.Invalid("book_id"))
		return
	case input.Chapter == "" || utf8.RuneCountInString(input.Chapter) > 120 || strings.ContainsRune(input.Chapter, 0):
		httpx.WriteError(w, req, httpx.Invalid("chapter"))
		return
	case utf8.RuneCountInString(input.Agenda) > 500 || strings.ContainsRune(input.Agenda, 0):
		httpx.WriteError(w, req, httpx.Invalid("agenda"))
		return
	case !input.StartsAt.After(time.Now()) || input.StartsAt.After(time.Now().AddDate(5, 0, 0)):
		httpx.WriteError(w, req, httpx.Invalid("starts_at"))
		return
	}
	r.changeRoom(w, req, func(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, _ string) error {
		var found bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM shelf.books WHERE space_id=$1 AND id=$2 AND active)`, spaceID, input.BookID).Scan(&found); err != nil {
			return err
		}
		if !found {
			return httpx.Unavailable
		}
		if req.Method == http.MethodPost {
			result, err := tx.Exec(ctx, `
				INSERT INTO shelf.club_sessions(space_id,book_id,chapter,agenda,starts_at,weekly)
				SELECT $1,$2,$3,$4,$5,$6 WHERE
					(SELECT count(*) FROM shelf.club_sessions WHERE space_id=$1 AND (weekly OR starts_at>now()))<100`,
				spaceID, input.BookID, input.Chapter, input.Agenda, input.StartsAt, input.Weekly)
			if err == nil && result.RowsAffected() == 0 {
				return httpx.Invalid("sessions")
			}
			return err
		}
		id, err := httpx.PathUUID(req, "id")
		if err != nil {
			return err
		}
		result, err := tx.Exec(ctx, `
			UPDATE shelf.club_sessions SET book_id=$2,chapter=$3,agenda=$4,starts_at=$5,weekly=$6
			WHERE space_id=$1 AND id=$7 AND (weekly OR starts_at>now())`,
			spaceID, input.BookID, input.Chapter, input.Agenda, input.StartsAt, input.Weekly, id)
		if err == nil && result.RowsAffected() == 0 {
			return httpx.Unavailable
		}
		return err
	})
}

func (r routes) cancelClub(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	r.changeRoom(w, req, func(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, _ string) error {
		result, err := tx.Exec(ctx, `DELETE FROM shelf.club_sessions WHERE space_id=$1 AND id=$2`, spaceID, id)
		if err == nil && result.RowsAffected() == 0 {
			return httpx.Unavailable
		}
		return err
	})
}

func (r routes) rsvp(w http.ResponseWriter, req *http.Request) {
	id, err := httpx.PathUUID(req, "id")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Attending *bool `json:"attending"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.Attending == nil {
		httpx.WriteError(w, req, httpx.Invalid("attending"))
		return
	}
	r.changeRoom(w, req, func(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, sub string) error {
		var found bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM shelf.club_sessions c
				JOIN shelf.books b ON b.id=c.book_id AND b.space_id=c.space_id AND b.active
				WHERE c.space_id=$1 AND c.id=$2 AND (c.weekly OR c.starts_at>now()))`, spaceID, id).Scan(&found); err != nil {
			return err
		}
		if !found {
			return httpx.Unavailable
		}
		if *input.Attending {
			_, err := tx.Exec(ctx, `INSERT INTO shelf.club_rsvps(session_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, id, sub)
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM shelf.club_rsvps WHERE session_id=$1 AND user_id=$2`, id, sub)
		return err
	})
}
