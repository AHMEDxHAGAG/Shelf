package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/books"
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	defaultProviderCacheRetentionDays = 7
	defaultInviteRetentionDays        = 0
	defaultTrashRetentionDays         = 0
	pruneBatchSize                    = 500
)

type options struct {
	trashRetention         time.Duration
	providerCacheRetention time.Duration
	inviteRetention        time.Duration
	dryRun                 bool
}

func main() {
	opts, err := parseOptions(os.Args[1:])
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, opts); err != nil {
		log.Fatal(err)
	}
}

func parseOptions(args []string) (options, error) {
	trashDays, err := retentionDaysFromEnv("TRASH_RETENTION_DAYS", defaultTrashRetentionDays)
	if err != nil {
		return options{}, err
	}
	cacheDays, err := retentionDaysFromEnv("PROVIDER_CACHE_RETENTION_DAYS", defaultProviderCacheRetentionDays)
	if err != nil {
		return options{}, err
	}
	inviteDays, err := retentionDaysFromEnv("INVITE_RETENTION_DAYS", defaultInviteRetentionDays)
	if err != nil {
		return options{}, err
	}
	dryRunEnv, err := boolFromEnv("MAINTENANCE_DRY_RUN", false)
	if err != nil {
		return options{}, err
	}

	fs := flag.NewFlagSet("maintenance", flag.ContinueOnError)
	fs.IntVar(&trashDays, "trash-retention-days", trashDays, "purge trashed books older than N days (0 disables)")
	fs.IntVar(&cacheDays, "provider-cache-retention-days", cacheDays, "prune expired provider_cache 200 rows older than N days past expiry and all expired 404 rows (0 disables)")
	fs.IntVar(&inviteDays, "invite-retention-days", inviteDays, "prune expired/revoked shelf.invites older than N days (0 disables)")
	dryRun := fs.Bool("dry-run", dryRunEnv, "log what would be pruned without deleting rows or blobs")
	if err := fs.Parse(args); err != nil {
		return options{}, err
	}

	trashRetention, err := daysToDuration("TRASH_RETENTION_DAYS", trashDays)
	if err != nil {
		return options{}, err
	}
	cacheRetention, err := daysToDuration("PROVIDER_CACHE_RETENTION_DAYS", cacheDays)
	if err != nil {
		return options{}, err
	}
	inviteRetention, err := daysToDuration("INVITE_RETENTION_DAYS", inviteDays)
	if err != nil {
		return options{}, err
	}
	return options{
		trashRetention:         trashRetention,
		providerCacheRetention: cacheRetention,
		inviteRetention:        inviteRetention,
		dryRun:                 *dryRun,
	}, nil
}

func run(ctx context.Context, opts options) error {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL_DIRECT")
	}
	database, err := db.Open(ctx, dsn)
	if err != nil {
		return err
	}
	defer database.Close()

	if opts.dryRun {
		expiredTrash, trashErr := countExpiredTrash(ctx, database, opts.trashRetention)
		expiredCache, cacheErr := countExpiredProviderCache(ctx, database, opts.providerCacheRetention)
		agedInvites, inviteErr := countAgedInvites(ctx, database, opts.inviteRetention)
		expiredLeases, leaseErr := countExpiredPresenceLeases(ctx, database)
		log.Printf("DRY RUN: would purge %d expired trashed book(s), %d expired provider_cache row(s), %d aged expired/revoked invite(s), and %d expired presence lease(s)",
			expiredTrash, expiredCache, agedInvites, expiredLeases)
		return errors.Join(trashErr, cacheErr, inviteErr, leaseErr)
	}

	blob := covers.NewBlobClient(os.Getenv("BLOB_READ_WRITE_TOKEN"), os.Getenv("BLOB_PUBLIC_HOST"))
	if !blob.Ready() {
		return errors.New("configure BLOB_READ_WRITE_TOKEN and a valid BLOB_PUBLIC_HOST if specified")
	}
	purgedTrash, trashErr := purgeExpiredTrash(ctx, database, opts.trashRetention)
	prunedCache, cacheErr := pruneProviderCache(ctx, database, opts.providerCacheRetention)
	prunedInvites, inviteErr := pruneAgedInvites(ctx, database, opts.inviteRetention)
	prunedLeases, leaseErr := pruneExpiredPresenceLeases(ctx, database)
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
	} else {
		var pending bool
		pdfErr = database.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.pdf_upload_attempts
			WHERE state IN ('pending','cleanup_needed'))`).Scan(&pending)
		if pdfErr == nil && pending {
			pdfErr = errors.New("private PDF cleanup blocked: configure PDF_STORAGE_* or AWS_ENDPOINT_URL_S3 and AWS credentials")
		}
	}
	log.Printf("Purged %d expired trashed book(s), pruned %d expired provider_cache row(s), pruned %d aged invite(s), pruned %d expired presence lease(s), reconciled %d cover upload intent(s), removed %d orphaned cover(s), and cleaned %d private PDF attempt(s)",
		purgedTrash, prunedCache, prunedInvites, prunedLeases, reconciled, removed, pdfCleaned)
	return errors.Join(trashErr, cacheErr, inviteErr, leaseErr, reconcileErr, orphanErr, pdfErr)
}

func boolFromEnv(name string, defaultValue bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return defaultValue, nil
	}
	val, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean (true/false/1/0)", name)
	}
	return val, nil
}

func retentionDaysFromEnv(name string, defaultDays int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return defaultDays, nil
	}
	days, err := strconv.Atoi(raw)
	if err != nil || days < 0 || days > 36500 {
		return 0, fmt.Errorf("%s must be 0 (disabled) or an integer between 1 and 36500", name)
	}
	return days, nil
}

func daysToDuration(name string, days int) (time.Duration, error) {
	if days < 0 || days > 36500 {
		return 0, fmt.Errorf("%s must be 0 (disabled) or an integer between 1 and 36500", name)
	}
	if days == 0 {
		return 0, nil
	}
	return time.Duration(days) * 24 * time.Hour, nil
}

func trashRetentionFromEnv() (time.Duration, error) {
	days, err := retentionDaysFromEnv("TRASH_RETENTION_DAYS", defaultTrashRetentionDays)
	if err != nil {
		return 0, err
	}
	return daysToDuration("TRASH_RETENTION_DAYS", days)
}

func providerCacheRetentionFromEnv() (time.Duration, error) {
	days, err := retentionDaysFromEnv("PROVIDER_CACHE_RETENTION_DAYS", defaultProviderCacheRetentionDays)
	if err != nil {
		return 0, err
	}
	return daysToDuration("PROVIDER_CACHE_RETENTION_DAYS", days)
}

func inviteRetentionFromEnv() (time.Duration, error) {
	days, err := retentionDaysFromEnv("INVITE_RETENTION_DAYS", defaultInviteRetentionDays)
	if err != nil {
		return 0, err
	}
	return daysToDuration("INVITE_RETENTION_DAYS", days)
}

func countExpiredTrash(ctx context.Context, database *db.DB, retention time.Duration) (int64, error) {
	if retention <= 0 {
		return 0, nil
	}
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	var count int64
	err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.books
		WHERE NOT active AND deleted_at <= clock_timestamp() - make_interval(secs => $1)`,
		retention.Seconds()).Scan(&count)
	return count, err
}

func countExpiredProviderCache(ctx context.Context, database *db.DB, staleRetention time.Duration) (int64, error) {
	if staleRetention <= 0 {
		return 0, nil
	}
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	var count int64
	err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.provider_cache
		WHERE expires_at <= clock_timestamp()
		  AND (status = 404 OR expires_at <= clock_timestamp() - make_interval(secs => $1))`,
		staleRetention.Seconds()).Scan(&count)
	return count, err
}

func pruneProviderCache(ctx context.Context, database *db.DB, staleRetention time.Duration) (int64, error) {
	if staleRetention <= 0 {
		return 0, nil
	}
	secs := staleRetention.Seconds()
	var total int64
	for {
		batchCtx, cancel := context.WithTimeout(ctx, db.Timeout)
		tag, err := database.Exec(batchCtx, `WITH doomed AS (
			SELECT provider, cache_key FROM shelf.provider_cache
			WHERE expires_at <= clock_timestamp()
			  AND (status = 404 OR expires_at <= clock_timestamp() - make_interval(secs => $1))
			ORDER BY expires_at
			LIMIT $2
			FOR UPDATE SKIP LOCKED
		)
		DELETE FROM shelf.provider_cache c
		USING doomed d
		WHERE c.provider = d.provider AND c.cache_key = d.cache_key`, secs, pruneBatchSize)
		cancel()
		if err != nil {
			return total, err
		}
		n := tag.RowsAffected()
		total += n
		if n < pruneBatchSize || ctx.Err() != nil {
			return total, ctx.Err()
		}
	}
}

func countAgedInvites(ctx context.Context, database *db.DB, retention time.Duration) (int64, error) {
	if retention <= 0 {
		return 0, nil
	}
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	var count int64
	err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.invites
		WHERE expires_at <= clock_timestamp() - make_interval(secs => $1)
		   OR (revoked_at IS NOT NULL AND revoked_at <= clock_timestamp() - make_interval(secs => $1))`,
		retention.Seconds()).Scan(&count)
	return count, err
}

func pruneAgedInvites(ctx context.Context, database *db.DB, retention time.Duration) (int64, error) {
	if retention <= 0 {
		return 0, nil
	}
	secs := retention.Seconds()
	var total int64
	for {
		batchCtx, cancel := context.WithTimeout(ctx, db.Timeout)
		tag, err := database.Exec(batchCtx, `WITH doomed AS (
			SELECT id FROM shelf.invites
			WHERE expires_at <= clock_timestamp() - make_interval(secs => $1)
			   OR (revoked_at IS NOT NULL AND revoked_at <= clock_timestamp() - make_interval(secs => $1))
			ORDER BY least(expires_at, coalesce(revoked_at, expires_at))
			LIMIT $2
			FOR UPDATE SKIP LOCKED
		)
		DELETE FROM shelf.invites i
		USING doomed d
		WHERE i.id = d.id`, secs, pruneBatchSize)
		cancel()
		if err != nil {
			return total, err
		}
		n := tag.RowsAffected()
		total += n
		if n < pruneBatchSize || ctx.Err() != nil {
			return total, ctx.Err()
		}
	}
}

func countExpiredPresenceLeases(ctx context.Context, database *db.DB) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	var count int64
	err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.presence_leases
		WHERE expires_at <= clock_timestamp() - interval '2 minutes'`).Scan(&count)
	return count, err
}

func pruneExpiredPresenceLeases(ctx context.Context, database *db.DB) (int64, error) {
	var total int64
	for {
		batchCtx, cancel := context.WithTimeout(ctx, db.Timeout)
		tag, err := database.Exec(batchCtx, `WITH doomed AS (
			SELECT ctid FROM shelf.presence_leases
			WHERE expires_at <= clock_timestamp() - interval '2 minutes'
			ORDER BY expires_at
			LIMIT $1
			FOR UPDATE SKIP LOCKED
		)
		DELETE FROM shelf.presence_leases l
		USING doomed d
		WHERE l.ctid = d.ctid`, pruneBatchSize)
		cancel()
		if err != nil {
			return total, err
		}
		n := tag.RowsAffected()
		total += n
		if n < pruneBatchSize || ctx.Err() != nil {
			return total, ctx.Err()
		}
	}
}

func purgeExpiredTrash(ctx context.Context, database *db.DB, retention time.Duration) (int64, error) {
	if retention <= 0 {
		return 0, nil
	}
	var cursor uuid.UUID
	var purged int64
	var failures error
	secs := retention.Seconds()
	for {
		spaceIDs, err := expiredTrashSpaces(ctx, database, secs, cursor)
		if err != nil {
			return purged, errors.Join(failures, err)
		}
		for _, spaceID := range spaceIDs {
			count, err := purgeSpaceExpiredTrash(ctx, database, spaceID, secs)
			purged += count
			if err != nil {
				failures = errors.Join(failures, fmt.Errorf("space %s expired trash: %w", spaceID, err))
			}
			if ctx.Err() != nil {
				return purged, errors.Join(failures, ctx.Err())
			}
			cursor = spaceID
		}
		if len(spaceIDs) < candidatePageSize {
			return purged, failures
		}
	}
}

func expiredTrashSpaces(ctx context.Context, database *db.DB, secs float64, cursor uuid.UUID) ([]uuid.UUID, error) {
	ctx, cancel := context.WithTimeout(ctx, db.Timeout)
	defer cancel()
	rows, err := database.Query(ctx, `SELECT DISTINCT space_id FROM shelf.books
		WHERE NOT active
		  AND deleted_at <= clock_timestamp() - make_interval(secs => $1)
		  AND space_id > $2
		ORDER BY space_id LIMIT $3`, secs, cursor, candidatePageSize)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

func purgeSpaceExpiredTrash(ctx context.Context, database *db.DB, spaceID uuid.UUID, secs float64) (int64, error) {
	var total int64
	for {
		var deleted int64
		var more bool
		err := database.WithSpaceLock(ctx, spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
			rows, err := tx.Query(ctx, `SELECT id FROM shelf.books
				WHERE space_id=$1 AND NOT active
				  AND deleted_at <= clock_timestamp() - make_interval(secs => $2)
				ORDER BY deleted_at, id LIMIT $3 FOR UPDATE`, spaceID, secs, candidatePageSize)
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			if err != nil || len(ids) == 0 {
				return err
			}
			more = len(ids) == candidatePageSize
			deleted, err = books.PurgeTrashedBooks(ctx, tx, spaceID, ids)
			if err != nil || deleted == 0 {
				return err
			}
			return db.BumpRevision(ctx, tx, spaceID)
		})
		if err != nil {
			return total, err
		}
		total += deleted
		if !more || ctx.Err() != nil {
			return total, ctx.Err()
		}
	}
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
		WHERE (c.created_at < now()-interval '24 hours' OR c.retiring_at IS NOT NULL)
		  AND (c.created_at,c.id)>($1,$2)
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
			AND (created_at < now()-interval '24 hours' OR retiring_at IS NOT NULL)
			FOR UPDATE SKIP LOCKED`, cover.spaceID, cover.id).Scan(&locked)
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
