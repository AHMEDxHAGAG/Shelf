package covers

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	coverLease = 60 * time.Second
	coverWork  = 40 * time.Second
	// Keep reservations beyond the deployed function ceiling and the PUT timeout.
	coverCleanupGrace = 10 * time.Minute
	maxCoverBytes     = 800_000_000
	maxCoverWrites    = 1_500
)

type attempt struct {
	id, spaceID uuid.UUID
	subject     string
	path        string
	workUntil   time.Time
}

type admissionLimit struct{ retryAfter int64 }

func (*admissionLimit) Error() string { return "cover admission budget exceeded" }

func admit(ctx context.Context, database *db.DB, spaceID uuid.UUID, subject string) (attempt, error) {
	a := attempt{id: uuid.New(), spaceID: spaceID, subject: subject, workUntil: time.Now().Add(coverWork)}
	a.path = "covers/" + spaceID.String() + "/" + a.id.String() + ".jpg"
	err := database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_catalog.pg_advisory_xact_lock(7368656, 2)"); err != nil {
			return err
		}
		// Take the budget snapshot after waiting for the global admission lock.
		var recent, live, staged, writes, totalBytes int64
		var rateWait, leaseWait, projectWait float64
		err := tx.QueryRow(ctx, `WITH tick AS (SELECT statement_timestamp() AS at),
			subject_budget AS (
				SELECT count(*) FILTER (WHERE started_at > at-interval '1 minute') AS recent,
				       count(*) FILTER (WHERE state='pending' AND lease_expires_at>at) AS live,
				       coalesce(extract(epoch FROM min(started_at) FILTER (
				         WHERE started_at > at-interval '1 minute')+interval '1 minute'-at),1) AS rate_wait,
				       coalesce(extract(epoch FROM min(lease_expires_at) FILTER (
				         WHERE state='pending' AND lease_expires_at>at)-at),1) AS lease_wait
				FROM shelf.cover_attempts CROSS JOIN tick
				WHERE subject=$1 AND (started_at>at-interval '1 minute' OR
				      (state='pending' AND lease_expires_at>at))
				GROUP BY at
			), project_budget AS (
				SELECT coalesce(sum(billed_ops),0) AS writes,
				       coalesce(extract(epoch FROM min(started_at) FILTER (WHERE billed_ops>0)
				         +interval '30 days'-at),1) AS project_wait
				FROM shelf.cover_attempts CROSS JOIN tick
				WHERE started_at>at-interval '30 days' GROUP BY at
			)
			SELECT coalesce(recent,0),coalesce(live,0),
			       (SELECT count(*) FROM shelf.covers c WHERE c.uploader=$1 AND c.retiring_at IS NULL
			         AND c.created_at>at-interval '5 minutes' AND NOT EXISTS
			         (SELECT 1 FROM shelf.books b WHERE b.space_id=c.space_id AND b.cover_id=c.id)),
			       coalesce(writes,0)+(SELECT count(*) FROM shelf.covers c
			         WHERE c.created_at>at-interval '30 days' AND NOT EXISTS
			           (SELECT 1 FROM shelf.cover_attempts a WHERE a.blob_path=c.blob_path)),
			       coalesce((SELECT sum(bytes) FROM shelf.covers),0)+
			       coalesce((SELECT sum(reserved_bytes) FROM shelf.cover_attempts
			         WHERE state IN ('pending','cleanup_needed')),0),
			       coalesce(rate_wait,1),coalesce(lease_wait,1),coalesce(project_wait,1)
			FROM tick LEFT JOIN subject_budget ON true LEFT JOIN project_budget ON true`, subject).
			Scan(&recent, &live, &staged, &writes, &totalBytes, &rateWait, &leaseWait, &projectWait)
		if err != nil {
			return err
		}
		var wait float64
		if recent >= 10 {
			wait = max(wait, rateWait)
		}
		if live >= 2 {
			wait = max(wait, leaseWait)
		}
		if staged+live >= 5 || totalBytes+maxJPEGBytes > maxCoverBytes {
			wait = max(wait, 60)
		}
		if writes >= maxCoverWrites {
			wait = max(wait, 60, projectWait)
		}
		if wait > 0 {
			return &admissionLimit{retryAfter: int64(math.Ceil(wait))}
		}

		var remaining float64
		err = tx.QueryRow(ctx, `INSERT INTO shelf.cover_attempts
			(id,subject,space_id,started_at,lease_expires_at,blob_path,reserved_bytes,state)
			VALUES ($1,$2,$3,statement_timestamp(),statement_timestamp()+make_interval(secs=>$4),$5,$6,'pending')
			RETURNING greatest(0,extract(epoch FROM (lease_expires_at-make_interval(secs=>$7)-clock_timestamp())))::float8`,
			a.id, subject, spaceID, coverLease.Seconds(), a.path, maxJPEGBytes, (coverLease - coverWork).Seconds()).Scan(&remaining)
		if err != nil {
			return err
		}
		a.workUntil = time.Now().Add(time.Duration(min(remaining, coverWork.Seconds()) * float64(time.Second)))
		return nil
	})
	return a, err
}

func (h *Handler) startAttempt(w http.ResponseWriter, r *http.Request, spaceID uuid.UUID, sub string) (attempt, bool) {
	if !h.blob.Ready() {
		httpx.WriteError(w, r, httpx.Temporary)
		return attempt{}, false
	}
	a, err := admit(r.Context(), h.database, spaceID, sub)
	if err != nil {
		var limit *admissionLimit
		if errors.As(err, &limit) {
			w.Header().Set("Retry-After", strconv.FormatInt(limit.retryAfter, 10))
			httpx.WriteError(w, r, &httpx.Error{Status: http.StatusTooManyRequests, Code: "rate_limited",
				Message: "The cover upload limit has been reached. Try again later."})
		} else {
			httpx.WriteError(w, r, httpx.Temporary)
		}
		return attempt{}, false
	}
	return a, true
}

func finishAttempt(ctx context.Context, database *db.DB, a attempt, publicURL string, mayHaveUploaded bool) (bool, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), db.Timeout)
	defer cancel()
	if !mayHaveUploaded {
		_, err := database.Exec(ctx, `UPDATE shelf.cover_attempts SET state='failed',billed_ops=0,finished_at=clock_timestamp()
			WHERE id=$1 AND state='pending'`, a.id)
		return false, err
	}
	tag, err := database.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleanup_needed',public_url=nullif($2,''),
		finished_at=clock_timestamp() WHERE id=$1 AND state='pending'`, a.id, publicURL)
	// An ambiguous database commit leaves a committed row untouched.
	return tag.RowsAffected() == 1, err
}

func finalize(ctx context.Context, database *db.DB, a attempt, object blobObject, size int) error {
	return database.WithSpaceLock(ctx, a.spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if err := requireCoverAccess(ctx, tx, a.spaceID, a.subject); err != nil {
			return err
		}
		// Lock the intent before inserting the cover. A competing cleanup may already own it.
		var id uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM shelf.cover_attempts
			WHERE id=$1 AND state='pending' AND lease_expires_at>clock_timestamp() FOR UPDATE`, a.id).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.Temporary
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO shelf.covers (id,space_id,uploader,blob_path,public_url,mime,bytes)
			VALUES ($1,$2,$3,$4,$5,'image/jpeg',$6)`, a.id, a.spaceID, a.subject, a.path, object.URL, size); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='committed',public_url=$2,cover_id=$1,
			finished_at=clock_timestamp() WHERE id=$1 AND state='pending' AND lease_expires_at>clock_timestamp()`, a.id, object.URL)
		if err == nil && tag.RowsAffected() != 1 {
			return httpx.Temporary
		}
		return err
	})
}

// CleanupAttempt reconciles an expired intent. A deletion during the grace
// period keeps the intent and its reservation available for another sweep.
func CleanupAttempt(ctx context.Context, database *db.DB, deletePath func(context.Context, string) error, id uuid.UUID) (bool, error) {
	return cleanupAttempt(ctx, database, deletePath, id, false, coverCleanupGrace)
}

func cleanupAttempt(ctx context.Context, database *db.DB, deletePath func(context.Context, string) error, id uuid.UUID, allowUnexpired bool, grace time.Duration) (bool, error) {
	var key string
	var pastGrace, claimed bool
	err := database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		var state string
		// The DELETE must start after the horizon to settle the intent. A DELETE
		// started early may miss a PUT that completes while the response is in flight.
		err := tx.QueryRow(ctx, `SELECT coalesce(blob_path,''),state,
				clock_timestamp()>=GREATEST(lease_expires_at,started_at+make_interval(secs=>$3))
			FROM shelf.cover_attempts
			WHERE id=$1 AND state IN ('pending','cleanup_needed')
			  AND (lease_expires_at<=clock_timestamp() OR ($2 AND state='cleanup_needed'))
			FOR UPDATE SKIP LOCKED`, id, allowUnexpired, grace.Seconds()).Scan(&key, &state, &pastGrace)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		// Preserve any committed cover, attached or still staged. A soft-deleted
		// book remains a reference, and the normal orphan sweep owns staged covers.
		var committed *uuid.UUID
		err = tx.QueryRow(ctx, `SELECT coalesce(
			(SELECT c.id FROM shelf.covers c WHERE c.blob_path=$2),
			(SELECT b.cover_id FROM shelf.books b JOIN shelf.cover_attempts a
			 ON a.cover_id=b.cover_id AND a.space_id=b.space_id WHERE a.id=$1 LIMIT 1)
		)`, id, key).Scan(&committed)
		if err != nil {
			return err
		}
		if committed != nil {
			_, err = tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='committed',cover_id=$2,
				finished_at=clock_timestamp() WHERE id=$1`, id, *committed)
			return err
		}
		if state == "pending" {
			if _, err := tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleanup_needed',
				finished_at=clock_timestamp() WHERE id=$1`, id); err != nil {
				return err
			}
		}
		claimed = true
		return nil
	})
	if err != nil || !claimed {
		return false, err
	}

	if key != "" {
		deleteCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := deletePath(deleteCtx, key); err != nil {
			return false, fmt.Errorf("delete cover object: %w", err)
		}
	}
	if !pastGrace {
		return false, nil
	}

	var cleaned bool
	err = database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		var locked string
		err := tx.QueryRow(ctx, `SELECT coalesce(blob_path,'') FROM shelf.cover_attempts
			WHERE id=$1 AND state='cleanup_needed' FOR UPDATE`, id).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var committed *uuid.UUID
		err = tx.QueryRow(ctx, `SELECT coalesce(
			(SELECT c.id FROM shelf.covers c WHERE c.blob_path=$2),
			(SELECT b.cover_id FROM shelf.books b JOIN shelf.cover_attempts a
			 ON a.cover_id=b.cover_id AND a.space_id=b.space_id WHERE a.id=$1 LIMIT 1)
		)`, id, locked).Scan(&committed)
		if err != nil {
			return err
		}
		if committed != nil {
			_, err = tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='committed',cover_id=$2,
				finished_at=clock_timestamp() WHERE id=$1`, id, *committed)
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleaned',finished_at=clock_timestamp() WHERE id=$1`, id)
		cleaned = err == nil
		return err
	})
	return cleaned && err == nil, err
}
