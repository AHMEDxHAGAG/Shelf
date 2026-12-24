package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL_DIRECT")
	}
	database, err := db.Open(ctx, dsn)
	if err != nil {
		return err
	}
	defer database.Close()
	blob := covers.NewBlobClient(os.Getenv("BLOB_READ_WRITE_TOKEN"), os.Getenv("BLOB_PUBLIC_HOST"))
	if !blob.Ready() {
		return errors.New("configure BLOB_READ_WRITE_TOKEN and a valid BLOB_PUBLIC_HOST if specified")
	}
	reconciled, reconcileErr := cleanCoverAttempts(ctx, database, blob.DeletePath)
	removed, orphanErr := cleanOrphanCovers(ctx, database, blob)

	var pdfCleaned int
	var pdfErr error
	if pdfCfg, configured := pdfs.StorageConfigFromEnv(); configured {
		pdfStorage, err := pdfs.NewStorage(pdfCfg)
		if err != nil {
			pdfErr = fmt.Errorf("private PDF storage config: %w", err)
		} else {
			pdfCleaned, pdfErr = pdfs.CleanExpired(ctx, database, pdfStorage.Delete)
		}
	}
	log.Printf("Reconciled %d cover upload intent(s), removed %d orphaned cover(s), and cleaned %d private PDF attempt(s)",
		reconciled, removed, pdfCleaned)
	return errors.Join(reconcileErr, orphanErr, pdfErr)
}

type blobDeleter interface {
	Delete(context.Context, string) error
}

type orphanCover struct {
	id, spaceID uuid.UUID
	createdAt   time.Time
}

const candidatePageSize = 100

type expiredAttempt struct {
	id        uuid.UUID
	expiresAt time.Time
}

func cleanCoverAttempts(ctx context.Context, database *db.DB, deletePath func(context.Context, string) error) (int, error) {
	var cursor expiredAttempt
	var cleaned int
	var failures error
	for {
		candidates, err := expiredAttempts(ctx, database, cursor)
		if err != nil {
			return cleaned, errors.Join(failures, err)
		}
		for _, candidate := range candidates {
			removed, err := covers.CleanupAttempt(ctx, database, deletePath, candidate.id)
			if err != nil {
				failures = errors.Join(failures, fmt.Errorf("cover upload intent %s: %w", candidate.id, err))
			}
			if removed {
				cleaned++
			}
			if ctx.Err() != nil {
				return cleaned, errors.Join(failures, ctx.Err())
			}
			cursor = candidate
		}
		if len(candidates) < candidatePageSize {
			break
		}
	}

	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	_, err := database.Exec(ctx, `DELETE FROM shelf.cover_attempts
		WHERE started_at<=clock_timestamp()-interval '30 days' AND state IN ('failed','cleaned','committed')`)
	return cleaned, errors.Join(failures, err)
}

func expiredAttempts(ctx context.Context, database *db.DB, cursor expiredAttempt) ([]expiredAttempt, error) {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	rows, err := database.Query(ctx, `SELECT id,lease_expires_at FROM shelf.cover_attempts
		WHERE state IN ('pending','cleanup_needed') AND lease_expires_at<=statement_timestamp()
		  AND (lease_expires_at,id)>($1,$2)
		ORDER BY lease_expires_at,id LIMIT $3`, cursor.expiresAt, cursor.id, candidatePageSize)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (expiredAttempt, error) {
		var attempt expiredAttempt
		err := row.Scan(&attempt.id, &attempt.expiresAt)
		return attempt, err
	})
}

func cleanOrphanCovers(ctx context.Context, database *db.DB, blob blobDeleter) (int, error) {
	var cursor orphanCover
	var removed int
	var failures error
	for {
		candidates, err := orphanPage(ctx, database, cursor)
		if err != nil {
			return removed, errors.Join(failures, err)
		}
		for _, candidate := range candidates {
			marked, err := markRetiring(ctx, database, candidate)
			if err == nil && marked {
				var deleted bool
				deleted, err = removeRetiring(ctx, database, blob, candidate)
				if deleted {
					removed++
				}
			}
			if err != nil {
				failures = errors.Join(failures, fmt.Errorf("cover %s: %w", candidate.id, err))
			}
			if ctx.Err() != nil {
				return removed, errors.Join(failures, ctx.Err())
			}
			cursor = candidate
		}
		if len(candidates) < candidatePageSize {
			return removed, failures
		}
	}
}

func orphanPage(ctx context.Context, database *db.DB, cursor orphanCover) ([]orphanCover, error) {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	rows, err := database.Query(ctx, `SELECT id,space_id,created_at FROM shelf.covers c
		WHERE c.created_at < now()-interval '24 hours' AND (c.created_at,c.id)>($1,$2)
		  AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=c.space_id AND b.cover_id=c.id)
		ORDER BY c.created_at,c.id LIMIT $3`, cursor.createdAt, cursor.id, candidatePageSize)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (orphanCover, error) {
		var cover orphanCover
		err := row.Scan(&cover.id, &cover.spaceID, &cover.createdAt)
		return cover, err
	})
}

func markRetiring(ctx context.Context, database *db.DB, cover orphanCover) (bool, error) {
	marked := false
	// Book writes take the space lock before validating their cover. Use that order here too.
	err := database.WithSpaceLock(ctx, cover.spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		var locked uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM shelf.covers WHERE space_id=$1 AND id=$2
			AND created_at < now()-interval '24 hours' FOR UPDATE SKIP LOCKED`, cover.spaceID, cover.id).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.covers c SET retiring_at=coalesce(retiring_at,now())
			WHERE c.space_id=$1 AND c.id=$2
			  AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=c.space_id AND b.cover_id=c.id)`, cover.spaceID, cover.id)
		marked = tag.RowsAffected() == 1
		return err
	})
	return marked, err
}

const retireClaimLease = 30 * time.Second

func removeRetiring(ctx context.Context, database *db.DB, blob blobDeleter, cover orphanCover) (bool, error) {
	var publicURL string
	var claimed bool
	err := database.Transaction(ctx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT public_url FROM shelf.covers WHERE space_id=$1 AND id=$2
			AND retiring_at IS NOT NULL AND retiring_at<=clock_timestamp()
			FOR UPDATE SKIP LOCKED`, cover.spaceID, cover.id).Scan(&publicURL)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var referenced bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM shelf.books WHERE space_id=$1 AND cover_id=$2)`, cover.spaceID, cover.id).Scan(&referenced); err != nil {
			return err
		}
		if referenced {
			_, err := tx.Exec(ctx, "UPDATE shelf.covers SET retiring_at=NULL WHERE space_id=$1 AND id=$2", cover.spaceID, cover.id)
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.covers SET retiring_at=clock_timestamp()+make_interval(secs=>$3)
			WHERE space_id=$1 AND id=$2`, cover.spaceID, cover.id, retireClaimLease.Seconds())
		claimed = err == nil
		return err
	})
	if err != nil || !claimed {
		return false, err
	}

	deleteCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if err := blob.Delete(deleteCtx, publicURL); err != nil {
		// Release the claim lease so the next sweep can retry immediately.
		resetCtx, resetCancel := context.WithTimeout(context.WithoutCancel(ctx), db.Timeout)
		defer resetCancel()
		_, _ = database.Exec(resetCtx, `UPDATE shelf.covers SET retiring_at=least(retiring_at,clock_timestamp())
			WHERE space_id=$1 AND id=$2 AND retiring_at IS NOT NULL`, cover.spaceID, cover.id)
		return false, err
	}

	removed := false
	err = database.Transaction(ctx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		var locked uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM shelf.covers WHERE space_id=$1 AND id=$2
			AND retiring_at IS NOT NULL FOR UPDATE`, cover.spaceID, cover.id).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var referenced bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM shelf.books WHERE space_id=$1 AND cover_id=$2)`, cover.spaceID, cover.id).Scan(&referenced); err != nil {
			return err
		}
		if referenced {
			_, err := tx.Exec(ctx, "UPDATE shelf.covers SET retiring_at=NULL WHERE space_id=$1 AND id=$2", cover.spaceID, cover.id)
			return err
		}
		_, err = tx.Exec(ctx, "DELETE FROM shelf.covers WHERE space_id=$1 AND id=$2", cover.spaceID, cover.id)
		removed = err == nil
		return err
	})
	return removed && err == nil, err
}
