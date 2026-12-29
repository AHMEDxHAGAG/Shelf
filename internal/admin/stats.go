package admin

import (
	"context"
	"math"
	"net/http"
	"net/url"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/jackc/pgx/v5"
)

type StatsUsers struct {
	Total          int64 `json:"total"`
	Active1d       int64 `json:"active_1d"`
	Active7d       int64 `json:"active_7d"`
	Active30d      int64 `json:"active_30d"`
	Suspended      int64 `json:"suspended"`
	PlatformAdmins int64 `json:"platform_admins"`
	NewInRange     int64 `json:"new_in_range"`
}

type StatsSpaces struct {
	Total       int64 `json:"total"`
	Archived    int64 `json:"archived"`
	ActiveRooms int64 `json:"active_rooms"`
	OnlineUsers int64 `json:"online_users"`
}

type StatsCatalog struct {
	LiveBooks       int64   `json:"live_books"`
	TrashedBooks    int64   `json:"trashed_books"`
	Editions        int64   `json:"editions"`
	EditionsWithToc int64   `json:"editions_with_toc"`
	TocCoveragePct  float64 `json:"toc_coverage_pct"`
}

type StatsStorage struct {
	LivePDFs           int64 `json:"live_pdfs"`
	DrivePDFs          int64 `json:"drive_pdfs"`
	S3PDFs             int64 `json:"s3_pdfs"`
	TotalPDFBytes      int64 `json:"total_pdf_bytes"`
	DrivePDFBytes      int64 `json:"drive_pdf_bytes"`
	S3PDFBytes         int64 `json:"s3_pdf_bytes"`
	CleanupNeededPDFs  int64 `json:"cleanup_needed_pdfs"`
	ExpiredPendingPDFs int64 `json:"expired_pending_pdfs"`
	LiveCovers         int64 `json:"live_covers"`
	RetiringCovers     int64 `json:"retiring_covers"`
	CoverBytes         int64 `json:"cover_bytes"`
}

type StatsStudy struct {
	CompletedSessions int64   `json:"completed_sessions"`
	TotalSeconds      int64   `json:"total_seconds"`
	HoursInRange      float64 `json:"hours_in_range"`
}

type StatsSeriesPoint struct {
	Date         string `json:"date"`
	NewUsers     int64  `json:"new_users"`
	NewSpaces    int64  `json:"new_spaces"`
	BooksAdded   int64  `json:"books_added"`
	StudyMinutes int64  `json:"study_minutes"`
	ActiveUsers  int64  `json:"active_users"`
}

type StatsResponse struct {
	Range       string             `json:"range"`
	GeneratedAt time.Time          `json:"generated_at"`
	Users       StatsUsers         `json:"users"`
	Spaces      StatsSpaces        `json:"spaces"`
	Catalog     StatsCatalog       `json:"catalog"`
	Storage     StatsStorage       `json:"storage"`
	Study       StatsStudy         `json:"study"`
	Series      []StatsSeriesPoint `json:"series"`
}

func parseRangeDays(rawQuery string) (string, int, error) {
	values, err := url.ParseQuery(rawQuery)
	if err != nil {
		return "", 0, httpx.Malformed
	}
	r := values.Get("range")
	if r == "" {
		r = "30d"
	}
	if len(values["range"]) > 1 {
		return "", 0, httpx.Invalid("range")
	}
	switch r {
	case "7d":
		return "7d", 7, nil
	case "30d":
		return "30d", 30, nil
	case "90d":
		return "90d", 90, nil
	default:
		return "", 0, httpx.Invalid("range")
	}
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

func (r routes) getStats(w http.ResponseWriter, req *http.Request) {
	rangeLabel, days, err := parseRangeDays(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	out := StatsResponse{
		Range:       rangeLabel,
		GeneratedAt: time.Now().UTC(),
		Series:      []StatsSeriesPoint{},
	}

	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			WITH real_profiles AS (
				SELECT id, created_at, last_seen_at, suspended_at
				FROM shelf.profiles
				WHERE id NOT LIKE 'deleted:%'
			),
			activity_1d AS (
				SELECT id AS user_id FROM real_profiles WHERE last_seen_at >= now() - interval '1 day'
				UNION
				SELECT user_id FROM shelf.presence_leases WHERE updated_at >= now() - interval '1 day'
				UNION
				SELECT user_id FROM shelf.study_sessions WHERE updated_at >= now() - interval '1 day'
				UNION
				SELECT actor_id FROM shelf.activity_events WHERE actor_id IS NOT NULL AND created_at >= now() - interval '1 day'
			),
			activity_7d AS (
				SELECT id AS user_id FROM real_profiles WHERE last_seen_at >= now() - interval '7 days'
				UNION
				SELECT user_id FROM shelf.presence_leases WHERE updated_at >= now() - interval '7 days'
				UNION
				SELECT user_id FROM shelf.study_sessions WHERE updated_at >= now() - interval '7 days'
				UNION
				SELECT actor_id FROM shelf.activity_events WHERE actor_id IS NOT NULL AND created_at >= now() - interval '7 days'
			),
			activity_30d AS (
				SELECT id AS user_id FROM real_profiles WHERE last_seen_at >= now() - interval '30 days'
				UNION
				SELECT user_id FROM shelf.presence_leases WHERE updated_at >= now() - interval '30 days'
				UNION
				SELECT user_id FROM shelf.study_sessions WHERE updated_at >= now() - interval '30 days'
				UNION
				SELECT actor_id FROM shelf.activity_events WHERE actor_id IS NOT NULL AND created_at >= now() - interval '30 days'
			)
			SELECT
				(SELECT count(*) FROM real_profiles),
				(SELECT count(*) FROM activity_1d WHERE user_id NOT LIKE 'deleted:%'),
				(SELECT count(*) FROM activity_7d WHERE user_id NOT LIKE 'deleted:%'),
				(SELECT count(*) FROM activity_30d WHERE user_id NOT LIKE 'deleted:%'),
				(SELECT count(*) FROM real_profiles WHERE suspended_at IS NOT NULL),
				(SELECT count(*) FROM shelf.platform_admins pa JOIN real_profiles rp ON rp.id = pa.user_id WHERE rp.suspended_at IS NULL),
				(SELECT count(*) FROM real_profiles WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - make_interval(days => $1 - 1))`,
			days).Scan(
			&out.Users.Total,
			&out.Users.Active1d,
			&out.Users.Active7d,
			&out.Users.Active30d,
			&out.Users.Suspended,
			&out.Users.PlatformAdmins,
			&out.Users.NewInRange,
		); err != nil {
			return err
		}

		if err := tx.QueryRow(ctx, `SELECT
				(SELECT count(*) FROM shelf.spaces),
				(SELECT count(*) FROM shelf.spaces WHERE archived_at IS NOT NULL),
				(SELECT count(DISTINCT space_id) FROM shelf.presence_leases WHERE expires_at > now()),
				(SELECT count(DISTINCT user_id) FROM shelf.presence_leases WHERE expires_at > now())`).
			Scan(&out.Spaces.Total, &out.Spaces.Archived, &out.Spaces.ActiveRooms, &out.Spaces.OnlineUsers); err != nil {
			return err
		}

		if err := tx.QueryRow(ctx, `SELECT
				(SELECT count(*) FROM shelf.books WHERE active),
				(SELECT count(*) FROM shelf.books WHERE NOT active),
				(SELECT count(*) FROM shelf.editions e JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id) WHERE b.active),
				(SELECT count(*) FROM shelf.editions e JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
					WHERE b.active AND EXISTS (SELECT 1 FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL))`).
			Scan(&out.Catalog.LiveBooks, &out.Catalog.TrashedBooks, &out.Catalog.Editions, &out.Catalog.EditionsWithToc); err != nil {
			return err
		}
		if out.Catalog.Editions > 0 {
			out.Catalog.TocCoveragePct = round1(float64(out.Catalog.EditionsWithToc) * 100.0 / float64(out.Catalog.Editions))
		}

		if err := tx.QueryRow(ctx, `SELECT
				count(*) FILTER (WHERE retiring_at IS NULL),
				count(*) FILTER (WHERE retiring_at IS NULL AND storage_etag LIKE 'drive:%'),
				count(*) FILTER (WHERE retiring_at IS NULL AND storage_etag NOT LIKE 'drive:%'),
				coalesce(sum(byte_size) FILTER (WHERE retiring_at IS NULL), 0),
				coalesce(sum(byte_size) FILTER (WHERE retiring_at IS NULL AND storage_etag LIKE 'drive:%'), 0),
				coalesce(sum(byte_size) FILTER (WHERE retiring_at IS NULL AND storage_etag NOT LIKE 'drive:%'), 0),
				(SELECT count(*) FROM shelf.pdf_upload_attempts WHERE state = 'cleanup_needed'),
				(SELECT count(*) FROM shelf.pdf_upload_attempts WHERE state = 'pending' AND expires_at <= now()),
				(SELECT count(*) FROM shelf.covers WHERE retiring_at IS NULL),
				(SELECT count(*) FROM shelf.covers WHERE retiring_at IS NOT NULL),
				(SELECT coalesce(sum(bytes), 0) FROM shelf.covers WHERE retiring_at IS NULL)
			FROM shelf.edition_pdfs`).Scan(
			&out.Storage.LivePDFs,
			&out.Storage.DrivePDFs,
			&out.Storage.S3PDFs,
			&out.Storage.TotalPDFBytes,
			&out.Storage.DrivePDFBytes,
			&out.Storage.S3PDFBytes,
			&out.Storage.CleanupNeededPDFs,
			&out.Storage.ExpiredPendingPDFs,
			&out.Storage.LiveCovers,
			&out.Storage.RetiringCovers,
			&out.Storage.CoverBytes,
		); err != nil {
			return err
		}

		var rangeSeconds int64
		if err := tx.QueryRow(ctx, `SELECT
				count(*),
				coalesce(sum(accumulated_seconds), 0),
				coalesce(sum(accumulated_seconds) FILTER (WHERE updated_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - make_interval(days => $1 - 1)), 0)
			FROM shelf.study_sessions WHERE status = 'completed'`, days).
			Scan(&out.Study.CompletedSessions, &out.Study.TotalSeconds, &rangeSeconds); err != nil {
			return err
		}
		out.Study.HoursInRange = round1(float64(rangeSeconds) / 3600.0)

		rows, err := tx.Query(ctx, `
			WITH bounds AS (
				SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => $1 - 1))::date AS start_day,
				       (date_trunc('day', now() AT TIME ZONE 'UTC'))::date AS end_day
			),
			days AS (
				SELECT generate_series(start_day, end_day, interval '1 day')::date AS day
				FROM bounds
			),
			nu AS (
				SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS cnt
				FROM shelf.profiles, bounds
				WHERE id NOT LIKE 'deleted:%' AND (created_at AT TIME ZONE 'UTC')::date >= bounds.start_day
				GROUP BY 1
			),
			ns AS (
				SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS cnt
				FROM shelf.spaces, bounds
				WHERE (created_at AT TIME ZONE 'UTC')::date >= bounds.start_day
				GROUP BY 1
			),
			nb AS (
				SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS cnt
				FROM shelf.books, bounds
				WHERE (created_at AT TIME ZONE 'UTC')::date >= bounds.start_day
				GROUP BY 1
			),
			st AS (
				SELECT (updated_at AT TIME ZONE 'UTC')::date AS day, (sum(accumulated_seconds) / 60)::bigint AS mins
				FROM shelf.study_sessions, bounds
				WHERE status = 'completed' AND (updated_at AT TIME ZONE 'UTC')::date >= bounds.start_day
				GROUP BY 1
			),
			au AS (
				SELECT day, count(DISTINCT user_id) AS cnt FROM (
					SELECT (last_seen_at AT TIME ZONE 'UTC')::date AS day, id AS user_id
					FROM shelf.profiles, bounds
					WHERE last_seen_at IS NOT NULL AND id NOT LIKE 'deleted:%' AND (last_seen_at AT TIME ZONE 'UTC')::date >= bounds.start_day
					UNION
					SELECT (updated_at AT TIME ZONE 'UTC')::date, user_id
					FROM shelf.study_sessions, bounds
					WHERE user_id NOT LIKE 'deleted:%' AND (updated_at AT TIME ZONE 'UTC')::date >= bounds.start_day
					UNION
					SELECT (created_at AT TIME ZONE 'UTC')::date, actor_id
					FROM shelf.activity_events, bounds
					WHERE actor_id IS NOT NULL AND actor_id NOT LIKE 'deleted:%' AND (created_at AT TIME ZONE 'UTC')::date >= bounds.start_day
				) act
				GROUP BY 1
			)
			SELECT to_char(d.day, 'YYYY-MM-DD'),
				coalesce(nu.cnt, 0),
				coalesce(ns.cnt, 0),
				coalesce(nb.cnt, 0),
				coalesce(st.mins, 0),
				coalesce(au.cnt, 0)
			FROM days d
			LEFT JOIN nu ON nu.day = d.day
			LEFT JOIN ns ON ns.day = d.day
			LEFT JOIN nb ON nb.day = d.day
			LEFT JOIN st ON st.day = d.day
			LEFT JOIN au ON au.day = d.day
			ORDER BY d.day ASC`, days)
		if err != nil {
			return err
		}
		out.Series, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (StatsSeriesPoint, error) {
			var pt StatsSeriesPoint
			err := row.Scan(&pt.Date, &pt.NewUsers, &pt.NewSpaces, &pt.BooksAdded, &pt.StudyMinutes, &pt.ActiveUsers)
			return pt, err
		})
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}
