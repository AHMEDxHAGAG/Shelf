package goals

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type ReadingGoal struct {
	Year        int       `json:"year"`
	TargetBooks int       `json:"target_books"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type MonthlyCount struct {
	Month int `json:"month"`
	Count int `json:"count"`
}

type ReadingRun struct {
	ID         uuid.UUID `json:"id"`
	SpaceID    uuid.UUID `json:"space_id"`
	BookID     uuid.UUID `json:"book_id"`
	StartedAt  *string   `json:"started_at"`
	FinishedAt *string   `json:"finished_at"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

type GoalsSummary struct {
	Year              int            `json:"year"`
	TargetBooks       *int           `json:"target_books"`
	FinishedThisYear  int            `json:"finished_this_year"`
	CurrentStreakDays int            `json:"current_streak_days"`
	MonthlyCounts     []MonthlyCount `json:"monthly_counts"`
	Goals             []ReadingGoal  `json:"goals"`
	Runs              []ReadingRun   `json:"runs"`
}

type optional[T any] struct {
	present bool
	value   *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.present = true
	return json.Unmarshal(data, &o.value)
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/me/reading-goals", r.summary)
	mux.HandleFunc("PUT /api/v1/me/reading-goals/{year}", r.upsertGoal)
	mux.HandleFunc("DELETE /api/v1/me/reading-goals/{year}", r.deleteGoal)
	mux.HandleFunc("POST /api/v1/me/reading-runs", r.createRun)
	mux.HandleFunc("PATCH /api/v1/me/reading-runs/{runId}", r.updateRun)
	mux.HandleFunc("DELETE /api/v1/me/reading-runs/{runId}", r.deleteRun)
}

func parseYear(raw string) (int, bool) {
	y, err := strconv.Atoi(raw)
	if err != nil || y < 1900 || y > 2100 {
		return 0, false
	}
	return y, true
}

func parseDate(raw *string) (*time.Time, bool) {
	if raw == nil || *raw == "" {
		return nil, true
	}
	t, err := time.Parse("2006-01-02", *raw)
	if err != nil {
		return nil, false
	}
	utc := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
	return &utc, true
}

func formatDate(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := t.UTC().Format("2006-01-02")
	return &s
}

func computeStreakDays(days []time.Time, today time.Time) int {
	if len(days) == 0 {
		return 0
	}
	daySet := make(map[string]struct{}, len(days))
	for _, d := range days {
		daySet[d.UTC().Format("2006-01-02")] = struct{}{}
	}
	todayUTC := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC)
	cursor := todayUTC
	if _, ok := daySet[cursor.Format("2006-01-02")]; !ok {
		cursor = todayUTC.AddDate(0, 0, -1)
		if _, ok := daySet[cursor.Format("2006-01-02")]; !ok {
			return 0
		}
	}
	streak := 0
	for {
		if _, ok := daySet[cursor.Format("2006-01-02")]; !ok {
			break
		}
		streak++
		cursor = cursor.AddDate(0, 0, -1)
	}
	return streak
}

func (r routes) summary(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	year := time.Now().UTC().Year()
	if raw := req.URL.Query().Get("year"); raw != "" {
		y, ok := parseYear(raw)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("year"))
			return
		}
		year = y
	}

	result := GoalsSummary{
		Year:          year,
		MonthlyCounts: make([]MonthlyCount, 12),
		Goals:         []ReadingGoal{},
		Runs:          []ReadingRun{},
	}
	for i := range 12 {
		result.MonthlyCounts[i] = MonthlyCount{Month: i + 1, Count: 0}
	}

	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT year, target_books, updated_at
			FROM shelf.reading_goals
			WHERE user_id = $1
			ORDER BY year DESC`, sub)
		if err != nil {
			return err
		}
		for rows.Next() {
			var g ReadingGoal
			if err := rows.Scan(&g.Year, &g.TargetBooks, &g.UpdatedAt); err != nil {
				rows.Close()
				return err
			}
			g.UpdatedAt = g.UpdatedAt.UTC()
			if g.Year == year {
				t := g.TargetBooks
				result.TargetBooks = &t
			}
			result.Goals = append(result.Goals, g)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		// Load explicit reading runs (re-reads & editable dates) for active spaces and active books only.
		rrows, err := tx.Query(ctx, `
			SELECT rr.id, rr.space_id, rr.book_id, rr.started_at, rr.finished_at, rr.created_at, rr.updated_at
			FROM shelf.reading_runs rr
			JOIN shelf.members m ON m.space_id = rr.space_id AND m.user_id = rr.user_id AND m.left_at IS NULL
			JOIN shelf.books b ON b.space_id = rr.space_id AND b.id = rr.book_id AND b.active
			WHERE rr.user_id = $1
			ORDER BY rr.finished_at DESC NULLS FIRST, rr.created_at DESC
			LIMIT 500`, sub)
		if err != nil {
			return err
		}
		booksWithRuns := make(map[string]bool)
		var activityDays []time.Time
		for rrows.Next() {
			var run ReadingRun
			var started, finished *time.Time
			if err := rrows.Scan(&run.ID, &run.SpaceID, &run.BookID, &started, &finished, &run.CreatedAt, &run.UpdatedAt); err != nil {
				rrows.Close()
				return err
			}
			run.StartedAt = formatDate(started)
			run.FinishedAt = formatDate(finished)
			run.CreatedAt = run.CreatedAt.UTC()
			run.UpdatedAt = run.UpdatedAt.UTC()
			if finished != nil {
				booksWithRuns[run.SpaceID.String()+":"+run.BookID.String()] = true
				activityDays = append(activityDays, *finished)
				if finished.UTC().Year() == year {
					result.FinishedThisYear++
					result.MonthlyCounts[int(finished.UTC().Month())-1].Count++
				}
			}
			result.Runs = append(result.Runs, run)
		}
		rrows.Close()
		if err := rrows.Err(); err != nil {
			return err
		}

		// Include finished tracked books that don't yet have an explicit reading_run.
		trows, err := tx.Query(ctx, `
			SELECT t.space_id, t.book_id,
				coalesce(max(cc.checked_at), t.updated_at)
			FROM shelf.tracking t
			JOIN shelf.members m ON m.space_id = t.space_id AND m.user_id = t.user_id AND m.left_at IS NULL
			JOIN shelf.books b ON b.space_id = t.space_id AND b.id = t.book_id AND b.active
			LEFT JOIN shelf.chapter_checks cc
				ON cc.space_id = t.space_id AND cc.user_id = t.user_id AND cc.book_id = t.book_id
			WHERE t.user_id = $1 AND t.status = 'finished'
			GROUP BY t.space_id, t.book_id, t.updated_at`, sub)
		if err != nil {
			return err
		}
		for trows.Next() {
			var sid, bid uuid.UUID
			var finishedAt time.Time
			if err := trows.Scan(&sid, &bid, &finishedAt); err != nil {
				trows.Close()
				return err
			}
			key := sid.String() + ":" + bid.String()
			if booksWithRuns[key] {
				continue
			}
			utc := finishedAt.UTC()
			activityDays = append(activityDays, utc)
			if utc.Year() == year {
				result.FinishedThisYear++
				result.MonthlyCounts[int(utc.Month())-1].Count++
			}
		}
		trows.Close()
		if err := trows.Err(); err != nil {
			return err
		}

		// Add chapter check dates for accurate daily reading streaks.
		crows, err := tx.Query(ctx, `
			SELECT DISTINCT (cc.checked_at AT TIME ZONE 'UTC')::date
			FROM shelf.chapter_checks cc
			JOIN shelf.members m ON m.space_id = cc.space_id AND m.user_id = cc.user_id AND m.left_at IS NULL
			JOIN shelf.books b ON b.space_id = cc.space_id AND b.id = cc.book_id AND b.active
			WHERE cc.user_id = $1 AND cc.checked_at >= now() - interval '400 days'
			ORDER BY 1 DESC`, sub)
		if err != nil {
			return err
		}
		for crows.Next() {
			var day time.Time
			if err := crows.Scan(&day); err != nil {
				crows.Close()
				return err
			}
			activityDays = append(activityDays, day)
		}
		crows.Close()
		if err := crows.Err(); err != nil {
			return err
		}
		sort.Slice(activityDays, func(i, j int) bool { return activityDays[i].After(activityDays[j]) })
		result.CurrentStreakDays = computeStreakDays(activityDays, time.Now().UTC())
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func (r routes) upsertGoal(w http.ResponseWriter, req *http.Request) {
	year, ok := parseYear(req.PathValue("year"))
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("year"))
		return
	}
	var input struct {
		TargetBooks int `json:"target_books"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.TargetBooks < 1 || input.TargetBooks > 1000 {
		httpx.WriteError(w, req, httpx.Invalid("target_books"))
		return
	}
	sub := auth.Subject(req.Context())
	var saved ReadingGoal
	err := r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if err := auth.RequireProfile(ctx, tx, sub); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO shelf.reading_goals (user_id, year, target_books, updated_at)
			VALUES ($1, $2, $3, now())
			ON CONFLICT (user_id, year) DO UPDATE SET target_books = EXCLUDED.target_books, updated_at = now()
			RETURNING year, target_books, updated_at`, sub, year, input.TargetBooks).
			Scan(&saved.Year, &saved.TargetBooks, &saved.UpdatedAt)
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	saved.UpdatedAt = saved.UpdatedAt.UTC()
	httpx.JSON(w, http.StatusOK, saved)
}

func (r routes) deleteGoal(w http.ResponseWriter, req *http.Request) {
	year, ok := parseYear(req.PathValue("year"))
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("year"))
		return
	}
	sub := auth.Subject(req.Context())
	err := r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM shelf.reading_goals WHERE user_id = $1 AND year = $2`, sub, year)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) createRun(w http.ResponseWriter, req *http.Request) {
	var input struct {
		SpaceID    uuid.UUID `json:"space_id"`
		BookID     uuid.UUID `json:"book_id"`
		StartedAt  *string   `json:"started_at"`
		FinishedAt *string   `json:"finished_at"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.SpaceID == uuid.Nil || input.BookID == uuid.Nil {
		httpx.WriteError(w, req, httpx.Invalid("space_id", "book_id"))
		return
	}
	started, okS := parseDate(input.StartedAt)
	finished, okF := parseDate(input.FinishedAt)
	if !okS || !okF {
		httpx.WriteError(w, req, httpx.Invalid("started_at", "finished_at"))
		return
	}
	if started != nil && finished != nil && finished.Before(*started) {
		httpx.WriteError(w, req, httpx.Invalid("finished_at"))
		return
	}
	sub := auth.Subject(req.Context())
	var created ReadingRun
	err := r.database.WithSpaceLock(req.Context(), input.SpaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.Require(ctx, tx, input.SpaceID, sub, policy.Membership); err != nil {
			return err
		}
		var ok int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.books WHERE space_id = $1 AND id = $2 AND active`,
			input.SpaceID, input.BookID).Scan(&ok); err != nil {
			return err
		}
		var sOut, fOut *time.Time
		if err := tx.QueryRow(ctx, `
			INSERT INTO shelf.reading_runs (space_id, book_id, user_id, started_at, finished_at)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id, space_id, book_id, started_at, finished_at, created_at, updated_at`,
			input.SpaceID, input.BookID, sub, started, finished).
			Scan(&created.ID, &created.SpaceID, &created.BookID, &sOut, &fOut, &created.CreatedAt, &created.UpdatedAt); err != nil {
			return err
		}
		created.StartedAt = formatDate(sOut)
		created.FinishedAt = formatDate(fOut)
		created.CreatedAt = created.CreatedAt.UTC()
		created.UpdatedAt = created.UpdatedAt.UTC()
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (r routes) updateRun(w http.ResponseWriter, req *http.Request) {
	runID, err := httpx.PathUUID(req, "runId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		StartedAt  optional[string] `json:"started_at"`
		FinishedAt optional[string] `json:"finished_at"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var started, finished *time.Time
	if input.StartedAt.present {
		var ok bool
		started, ok = parseDate(input.StartedAt.value)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("started_at"))
			return
		}
	}
	if input.FinishedAt.present {
		var ok bool
		finished, ok = parseDate(input.FinishedAt.value)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("finished_at"))
			return
		}
	}
	sub := auth.Subject(req.Context())
	var updated ReadingRun
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var existingStart, existingFinish *time.Time
		if err := tx.QueryRow(ctx, `
			SELECT started_at, finished_at
			FROM shelf.reading_runs
			WHERE id = $1 AND user_id = $2
			FOR UPDATE`, runID, sub).
			Scan(&existingStart, &existingFinish); err != nil {
			return err
		}
		mergedStart := existingStart
		if input.StartedAt.present {
			mergedStart = started
		}
		mergedFinish := existingFinish
		if input.FinishedAt.present {
			mergedFinish = finished
		}
		if mergedStart != nil && mergedFinish != nil && mergedFinish.Before(*mergedStart) {
			return httpx.Invalid("finished_at")
		}
		var sOut, fOut *time.Time
		if err := tx.QueryRow(ctx, `
			UPDATE shelf.reading_runs
			SET started_at = $3, finished_at = $4, updated_at = now()
			WHERE id = $1 AND user_id = $2
			RETURNING id, space_id, book_id, started_at, finished_at, created_at, updated_at`,
			runID, sub, mergedStart, mergedFinish).
			Scan(&updated.ID, &updated.SpaceID, &updated.BookID, &sOut, &fOut, &updated.CreatedAt, &updated.UpdatedAt); err != nil {
			return err
		}
		updated.StartedAt = formatDate(sOut)
		updated.FinishedAt = formatDate(fOut)
		updated.CreatedAt = updated.CreatedAt.UTC()
		updated.UpdatedAt = updated.UpdatedAt.UTC()
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) deleteRun(w http.ResponseWriter, req *http.Request) {
	runID, err := httpx.PathUUID(req, "runId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.Transaction(req.Context(), pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM shelf.reading_runs WHERE id = $1 AND user_id = $2`, runID, sub)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
