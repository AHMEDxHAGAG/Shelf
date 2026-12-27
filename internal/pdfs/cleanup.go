package pdfs

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const cleanupPageSize = 100

type cleanupCandidate struct {
	ID         uuid.UUID
	StorageKey string
	PastGrace  bool
	Skip       bool
}

// CleanupStore abstracts the transactional steps of PDF attempt reconciliation
// so storage HTTP DELETE is always performed outside any DB transaction.
type CleanupStore interface {
	ClaimForCleanup(ctx context.Context, attemptID uuid.UUID, grace time.Duration) (cleanupCandidate, error)
	SettleCleaned(ctx context.Context, attemptID uuid.UUID) (bool, error)
}

type pgCleanupStore struct {
	database *db.DB
}

func (s *pgCleanupStore) ClaimForCleanup(ctx context.Context, attemptID uuid.UUID, grace time.Duration) (cleanupCandidate, error) {
	var result cleanupCandidate
	err := s.database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		var state string
		err := tx.QueryRow(ctx, `
			SELECT id, CASE WHEN EXISTS (SELECT 1 FROM shelf.drive_files f
     WHERE f.attempt_id=$1 AND f.original_etag IS NULL) THEN '' ELSE storage_key END, state,
				clock_timestamp() >= expires_at + make_interval(secs => $2)
			FROM shelf.pdf_upload_attempts
			WHERE id = $1
				AND state IN ('pending', 'cleanup_needed')
				AND (expires_at <= clock_timestamp() OR state = 'cleanup_needed')
			FOR UPDATE SKIP LOCKED`, attemptID, grace.Seconds()).
			Scan(&result.ID, &result.StorageKey, &state, &result.PastGrace)
		if errors.Is(err, pgx.ErrNoRows) {
			result.Skip = true
			return nil
		}
		if err != nil {
			return err
		}

		// Never delete an object that is still referenced by a live attachment.
		var liveAttachment bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM shelf.edition_pdfs
			WHERE attempt_id = $1 AND retiring_at IS NULL)`, attemptID).Scan(&liveAttachment); err != nil {
			return err
		}
		if liveAttachment {
			_, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
				SET state = 'committed', finished_at = coalesce(finished_at, clock_timestamp())
				WHERE id = $1`, attemptID)
			result.Skip = true
			return err
		}

		if state == "pending" {
			if _, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
				SET state = 'cleanup_needed', finished_at = clock_timestamp()
				WHERE id = $1`, attemptID); err != nil {
				return err
			}
		}
		return nil
	})
	return result, err
}

func (s *pgCleanupStore) SettleCleaned(ctx context.Context, attemptID uuid.UUID) (bool, error) {
	var settled bool
	err := s.database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		// Remove any retiring attachment row before marking the ledger cleaned.
		// Never delete a live attachment row.
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.edition_pdfs
			WHERE attempt_id = $1 AND retiring_at IS NOT NULL`, attemptID); err != nil {
			return err
		}
		var stillReferenced bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM shelf.edition_pdfs WHERE attempt_id = $1)`, attemptID).Scan(&stillReferenced); err != nil {
			return err
		}
		if stillReferenced {
			return nil
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
			SET state = 'cleaned', finished_at = clock_timestamp()
			WHERE id = $1 AND state = 'cleanup_needed'`, attemptID)
		settled = err == nil && tag.RowsAffected() == 1
		return err
	})
	return settled && err == nil, err
}

// CleanupAttempt reconciles a single expired or retiring PDF upload attempt.
// Object deletion runs strictly outside any database transaction. Attempts still
// within CleanupGrace after upload expiry remain cleanup_needed so a later sweep
// catches any late PUT before settling the ledger row and releasing byte quota.
func CleanupAttempt(ctx context.Context, database *db.DB, deleteKey func(context.Context, string) error, attemptID uuid.UUID) (bool, error) {
	return cleanupAttempt(ctx, &pgCleanupStore{database: database}, deleteKey, attemptID, CleanupGrace)
}

func cleanupAttempt(ctx context.Context, store CleanupStore, deleteKey func(context.Context, string) error, attemptID uuid.UUID, grace time.Duration) (bool, error) {
	candidate, err := store.ClaimForCleanup(ctx, attemptID, grace)
	if err != nil || candidate.Skip {
		return false, err
	}
	if candidate.StorageKey != "" {
		deleteCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := deleteKey(deleteCtx, candidate.StorageKey); err != nil {
			return false, fmt.Errorf("delete PDF object %s: %w", candidate.StorageKey, err)
		}
	}
	if !candidate.PastGrace {
		return false, nil
	}
	return store.SettleCleaned(ctx, attemptID)
}

type expiredPDFAttempt struct {
	id        uuid.UUID
	expiresAt time.Time
}

// CleanExpired sweeps expired pending and cleanup_needed PDF upload attempts.
func CleanExpired(ctx context.Context, database *db.DB, deleteKey func(context.Context, string) error) (int, error) {
	var cursor expiredPDFAttempt
	var cleaned int
	var failures error
	for {
		candidates, err := nextExpiredAttempts(ctx, database, cursor)
		if err != nil {
			return cleaned, errors.Join(failures, err)
		}
		for _, candidate := range candidates {
			removed, err := CleanupAttempt(ctx, database, deleteKey, candidate.id)
			if err != nil {
				failures = errors.Join(failures, fmt.Errorf("pdf upload attempt %s: %w", candidate.id, err))
			}
			if removed {
				cleaned++
			}
			if ctx.Err() != nil {
				return cleaned, errors.Join(failures, ctx.Err())
			}
			cursor = candidate
		}
		if len(candidates) < cleanupPageSize {
			break
		}
	}
	return cleaned, failures
}

func nextExpiredAttempts(ctx context.Context, database *db.DB, cursor expiredPDFAttempt) ([]expiredPDFAttempt, error) {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	rows, err := database.Query(ctx, `SELECT id, expires_at FROM shelf.pdf_upload_attempts
		WHERE state IN ('pending', 'cleanup_needed')
			AND (expires_at <= statement_timestamp() OR state = 'cleanup_needed')
			AND (expires_at, id) > ($1, $2)
		ORDER BY expires_at, id LIMIT $3`, cursor.expiresAt, cursor.id, cleanupPageSize)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (expiredPDFAttempt, error) {
		var item expiredPDFAttempt
		err := row.Scan(&item.id, &item.expiresAt)
		return item, err
	})
}
