package pdfs

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	MaxUserAttemptsPerMinute = 5
	MaxUserConcurrentPending = 2
	MaxSpacePDFBytes         = int64(500 << 20)
	MaxUserPDFBytes          = int64(1 << 30)
	// CleanupGrace waits beyond upload signature expiry before marking an attempt
	// cleaned so a late PUT cannot resurrect a deleted object key.
	CleanupGrace = 10 * time.Minute

	minPageCount         = 1
	maxPageCount         = 100000
	minPrintedPageOffset = -1000
	maxPrintedPageOffset = 10000
)

type PDFPosition struct {
	UserID string `json:"user_id"`
	Page   int    `json:"page"`
}

type EditionPDF struct {
	Drive             bool          `json:"drive,omitempty"`
	Positions         []PDFPosition `json:"positions,omitempty"`
	ID                uuid.UUID     `json:"id"`
	EditionID         uuid.UUID     `json:"edition_id"`
	OriginalFilename  string        `json:"original_filename"`
	ByteSize          int64         `json:"byte_size"`
	PageCount         int           `json:"page_count"`
	PrintedPageOffset int           `json:"printed_page_offset"`
	SHA256            string        `json:"sha256"`
	UploadedBy        string        `json:"uploaded_by"`
	CreatedAt         time.Time     `json:"created_at"`
	MaxChunkBytes     int64         `json:"max_chunk_bytes"`
}

type storedPDF struct {
	EditionPDF
	StorageKey  string
	StorageETag string
}

type uploadAttempt struct {
	OnlyIfEmpty      bool // completion precondition, never persisted
	ID               uuid.UUID
	SpaceID          uuid.UUID
	BookID           uuid.UUID
	EditionID        uuid.UUID
	UploadedBy       string
	StorageKey       string
	SHA256           string
	ByteSize         int64
	OriginalFilename string
	LegalAttestedAt  time.Time
	ExpiresAt        time.Time
}

func (a uploadAttempt) uploadInput() UploadInput {
	return UploadInput{
		OriginalFilename: a.OriginalFilename,
		ByteSize:         a.ByteSize,
		SHA256:           a.SHA256,
		LegalAttestation: true,
	}
}

type admissionLimit struct {
	retryAfter int64
	message    string
}

func (e *admissionLimit) Error() string { return e.message }

// Store encapsulates the PostgreSQL persistence boundary for private PDFs.
type Store interface {
	GetMetadata(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) (storedPDF, error)
	SavePosition(ctx context.Context, spaceID, bookID, editionID, pdfID uuid.UUID, sub string, page int, previous *int) error
	GetLivePDF(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) (storedPDF, error)
	AdmitUpload(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string, input UploadInput) (uploadAttempt, error)
	FailAttempt(ctx context.Context, attemptID uuid.UUID, mayHaveUploaded bool) error
	LoadPendingAttempt(ctx context.Context, spaceID, bookID, editionID, attemptID uuid.UUID, sub string) (uploadAttempt, error)
	CommitUpload(ctx context.Context, attempt uploadAttempt, etag string, pageCount, printedPageOffset int) (EditionPDF, error)
	RetirePDF(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) error
	GetAnnotations(ctx context.Context, spaceID, bookID, editionID, expectedPDFID uuid.UUID, sub string, after int) (PDFAnnotations, error)
	SaveAnnotations(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string, input PutAnnotationsInput) (PDFAnnotations, error)
}

type pgStore struct {
	database *db.DB
}

// Only metadata distinguishes an empty edition. Content requests retain a 404.
var errNoAttachment = fmt.Errorf("edition has no live PDF: %w", httpx.Unavailable)

func (s *pgStore) GetLivePDF(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) (storedPDF, error) {
	return s.livePDF(ctx, spaceID, bookID, editionID, sub, false)
}

func (s *pgStore) GetMetadata(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) (storedPDF, error) {
	return s.livePDF(ctx, spaceID, bookID, editionID, sub, true)
}

func (s *pgStore) livePDF(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string, includePositions bool) (storedPDF, error) {
	var result storedPDF
	err := s.database.Snapshot(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.Membership); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			SELECT p.id, p.edition_id, p.original_filename, p.byte_size, p.page_count,
				p.printed_page_offset, p.sha256, p.uploaded_by, p.created_at,
				p.storage_key, p.storage_etag
			FROM shelf.edition_pdfs p
			JOIN shelf.editions e ON (e.space_id, e.book_id, e.id) = (p.space_id, p.book_id, p.edition_id)
			WHERE p.space_id = $1 AND p.book_id = $2 AND p.edition_id = $3
				AND e.book_active AND p.retiring_at IS NULL`,
			spaceID, bookID, editionID).Scan(
			&result.ID, &result.EditionID, &result.OriginalFilename, &result.ByteSize,
			&result.PageCount, &result.PrintedPageOffset, &result.SHA256, &result.UploadedBy,
			&result.CreatedAt, &result.StorageKey, &result.StorageETag,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			var active bool
			if e := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.editions
				WHERE space_id=$1 AND book_id=$2 AND id=$3 AND book_active)`,
				spaceID, bookID, editionID).Scan(&active); e != nil {
				return e
			}
			if active {
				return errNoAttachment
			}
		}
		if err != nil || !includePositions {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT r.user_id, r.page FROM shelf.pdf_positions r
			JOIN shelf.members m ON (m.space_id,m.user_id) = (r.space_id,r.user_id)
			WHERE r.pdf_id=$1 AND r.space_id=$2 AND m.left_at IS NULL
			ORDER BY r.updated_at DESC, r.user_id`, result.ID, spaceID)
		if err != nil {
			return err
		}
		result.Positions, err = pgx.CollectRows(rows, pgx.RowToStructByPos[PDFPosition])
		return err
	})
	if err != nil {
		return storedPDF{}, policy.Missing(err)
	}
	result.Drive = strings.HasPrefix(result.StorageETag, "drive:")
	result.CreatedAt = result.CreatedAt.UTC()
	result.MaxChunkBytes = MaxDeliveryChunkBytes
	return result, nil
}

func (s *pgStore) AdmitUpload(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string, input UploadInput) (uploadAttempt, error) {
	attemptID := uuid.New()
	key := ObjectKey(spaceID, attemptID)
	if fileType(input.OriginalFilename) == epubMIME {
		key = strings.TrimSuffix(key, ".pdf") + ".epub"
	}
	var a uploadAttempt
	err := s.database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_catalog.pg_advisory_xact_lock(7368656, 3)"); err != nil {
			return err
		}
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.AddOrEdit); err != nil {
			return err
		}
		var exists int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.editions
			WHERE space_id = $1 AND book_id = $2 AND id = $3 AND book_active`,
			spaceID, bookID, editionID).Scan(&exists); err != nil {
			return err
		}

		var recent, livePending int64
		var spaceBytes, userBytes int64
		var rateWait, leaseWait float64
		err := tx.QueryRow(ctx, `WITH tick AS (SELECT statement_timestamp() AS at),
			user_attempts AS (
				SELECT count(*) FILTER (WHERE created_at > at - interval '1 minute') AS recent,
				       count(*) FILTER (WHERE state = 'pending' AND expires_at > at) AS live_pending,
				       coalesce(extract(epoch FROM min(created_at) FILTER (
				         WHERE created_at > at - interval '1 minute') + interval '1 minute' - at), 1) AS rate_wait,
				       coalesce(extract(epoch FROM min(expires_at) FILTER (
				         WHERE state = 'pending' AND expires_at > at) - at), 1) AS lease_wait
				FROM shelf.pdf_upload_attempts CROSS JOIN tick
				WHERE uploaded_by = $1 AND (created_at > at - interval '1 minute' OR
				      (state = 'pending' AND expires_at > at))
				GROUP BY at
			)
			SELECT coalesce(ua.recent, 0), coalesce(ua.live_pending, 0),
			       coalesce((SELECT sum(byte_size) FROM shelf.pdf_upload_attempts
			         WHERE space_id = $2 AND state IN ('pending', 'committed', 'cleanup_needed')), 0),
			       coalesce((SELECT sum(byte_size) FROM shelf.pdf_upload_attempts
			         WHERE uploaded_by = $1 AND state IN ('pending', 'committed', 'cleanup_needed')), 0),
			       coalesce(ua.rate_wait, 1), coalesce(ua.lease_wait, 1)
			FROM tick LEFT JOIN user_attempts ua ON true`, sub, spaceID).
			Scan(&recent, &livePending, &spaceBytes, &userBytes, &rateWait, &leaseWait)
		if err != nil {
			return err
		}

		var wait float64
		if recent >= MaxUserAttemptsPerMinute {
			wait = max(wait, rateWait)
		}
		if livePending >= MaxUserConcurrentPending {
			wait = max(wait, leaseWait)
		}
		if wait > 0 {
			return &admissionLimit{
				retryAfter: max(int64(1), int64(math.Ceil(wait))),
				message:    "The PDF upload rate limit has been reached. Try again later.",
			}
		}
		if spaceBytes+input.ByteSize > MaxSpacePDFBytes {
			return &admissionLimit{
				retryAfter: 60,
				message:    "This space has reached its private PDF storage quota.",
			}
		}
		if userBytes+input.ByteSize > MaxUserPDFBytes {
			return &admissionLimit{
				retryAfter: 60,
				message:    "Your account has reached its private PDF storage quota.",
			}
		}

		a = uploadAttempt{
			ID:               attemptID,
			SpaceID:          spaceID,
			BookID:           bookID,
			EditionID:        editionID,
			UploadedBy:       sub,
			StorageKey:       key,
			SHA256:           input.SHA256,
			ByteSize:         input.ByteSize,
			OriginalFilename: input.OriginalFilename,
		}
		return tx.QueryRow(ctx, `INSERT INTO shelf.pdf_upload_attempts
			(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size,
			 original_filename, legal_attested_at, created_at, expires_at, state)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, statement_timestamp(), statement_timestamp(),
			        statement_timestamp() + make_interval(secs => $10), 'pending')
			RETURNING legal_attested_at, expires_at`,
			a.ID, a.SpaceID, a.BookID, a.EditionID, a.UploadedBy, a.StorageKey,
			a.SHA256, a.ByteSize, a.OriginalFilename, UploadLifetime.Seconds()).
			Scan(&a.LegalAttestedAt, &a.ExpiresAt)
	})
	if err != nil {
		return uploadAttempt{}, policy.Missing(err)
	}
	a.LegalAttestedAt = a.LegalAttestedAt.UTC()
	a.ExpiresAt = a.ExpiresAt.UTC()
	return a, nil
}

func (s *pgStore) FailAttempt(ctx context.Context, attemptID uuid.UUID, mayHaveUploaded bool) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), db.Timeout)
	defer cancel()
	nextState := "cleaned"
	if mayHaveUploaded {
		nextState = "cleanup_needed"
	}
	_, err := s.database.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
		SET state = $2, finished_at = clock_timestamp()
		WHERE id = $1 AND state = 'pending'`, attemptID, nextState)
	return err
}

func (s *pgStore) LoadPendingAttempt(ctx context.Context, spaceID, bookID, editionID, attemptID uuid.UUID, sub string) (uploadAttempt, error) {
	var a uploadAttempt
	err := s.database.Snapshot(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.AddOrEdit); err != nil {
			return err
		}
		var exists int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.editions
			WHERE space_id = $1 AND book_id = $2 AND id = $3 AND book_active`,
			spaceID, bookID, editionID).Scan(&exists); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT id, space_id, book_id, edition_id, uploaded_by, storage_key,
			sha256, byte_size, original_filename, legal_attested_at, expires_at
			FROM shelf.pdf_upload_attempts
			WHERE id = $1 AND space_id = $2 AND book_id = $3 AND edition_id = $4
				AND uploaded_by = $5 AND state = 'pending' AND expires_at > clock_timestamp()`,
			attemptID, spaceID, bookID, editionID, sub).Scan(
			&a.ID, &a.SpaceID, &a.BookID, &a.EditionID, &a.UploadedBy, &a.StorageKey,
			&a.SHA256, &a.ByteSize, &a.OriginalFilename, &a.LegalAttestedAt, &a.ExpiresAt,
		)
	})
	if err != nil {
		return uploadAttempt{}, policy.Missing(err)
	}
	a.LegalAttestedAt = a.LegalAttestedAt.UTC()
	a.ExpiresAt = a.ExpiresAt.UTC()
	return a, nil
}

func (s *pgStore) CommitUpload(ctx context.Context, attempt uploadAttempt, etag string, pageCount, printedPageOffset int) (EditionPDF, error) {
	var result EditionPDF
	err := s.database.WithSpaceLock(ctx, attempt.SpaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.Require(ctx, tx, attempt.SpaceID, attempt.UploadedBy, policy.AddOrEdit); err != nil {
			return err
		}
		var version int64
		if err := tx.QueryRow(ctx, `SELECT version FROM shelf.editions
			WHERE space_id = $1 AND book_id = $2 AND id = $3 AND book_active FOR UPDATE`,
			attempt.SpaceID, attempt.BookID, attempt.EditionID).Scan(&version); err != nil {
			return err
		}
		var lockedID uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM shelf.pdf_upload_attempts
			WHERE id = $1 AND space_id = $2 AND book_id = $3 AND edition_id = $4
				AND uploaded_by = $5 AND state = 'pending' AND expires_at > clock_timestamp()
			FOR UPDATE`,
			attempt.ID, attempt.SpaceID, attempt.BookID, attempt.EditionID, attempt.UploadedBy).Scan(&lockedID); err != nil {
			return err
		}

		if strings.HasPrefix(etag, "drive:") {
			tag, err := tx.Exec(ctx, `UPDATE shelf.drive_files SET verified_at=now() WHERE attempt_id=$1 AND file_id=$2 AND original_etag IS NULL`, attempt.ID, strings.TrimPrefix(etag, "drive:"))
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return httpx.Unavailable
			}
		}
		// Recheck physical byte quotas from the single attempt ledger (one row per
		// physical object across pending, committed, and retiring/cleanup_needed).
		// Exclude only this attempt itself because attempt.ByteSize is added below;
		// any live PDF being replaced transitions to cleanup_needed and remains
		// physically stored until maintenance cleans it, so it stays reserved.
		var spaceBytes, userBytes int64
		if err := tx.QueryRow(ctx, `SELECT
			coalesce((SELECT sum(byte_size) FROM shelf.pdf_upload_attempts
			  WHERE space_id = $1 AND state IN ('pending', 'committed', 'cleanup_needed') AND id <> $3), 0),
			coalesce((SELECT sum(byte_size) FROM shelf.pdf_upload_attempts
			  WHERE uploaded_by = $2 AND state IN ('pending', 'committed', 'cleanup_needed') AND id <> $3), 0)`,
			attempt.SpaceID, attempt.UploadedBy, attempt.ID).Scan(&spaceBytes, &userBytes); err != nil {
			return err
		}
		if spaceBytes+attempt.ByteSize > MaxSpacePDFBytes {
			return &admissionLimit{retryAfter: 60, message: "This space has reached its private PDF storage quota."}
		}
		if userBytes+attempt.ByteSize > MaxUserPDFBytes {
			return &admissionLimit{retryAfter: 60, message: "Your account has reached its private PDF storage quota."}
		}

		// Another upload can finish between batch review and completion. The
		// edition and space are locked here for both Drive and legacy uploads.
		if attempt.OnlyIfEmpty {
			var occupied bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM shelf.edition_pdfs
                WHERE space_id=$1 AND book_id=$2 AND edition_id=$3 AND retiring_at IS NULL)`,
				attempt.SpaceID, attempt.BookID, attempt.EditionID).Scan(&occupied); err != nil {
				return err
			}
			if occupied {
				conflict := httpx.Stale(version)
				conflict.Message = "This edition already has a PDF. Choose a different edition."
				return conflict
			}
		} else if _, err := tx.Exec(ctx, `UPDATE shelf.edition_pdfs SET retiring_at = clock_timestamp()
			WHERE space_id = $1 AND book_id = $2 AND edition_id = $3 AND retiring_at IS NULL`,
			attempt.SpaceID, attempt.BookID, attempt.EditionID); err != nil {
			return err
		}

		if err := tx.QueryRow(ctx, `INSERT INTO shelf.edition_pdfs
			(space_id, book_id, edition_id, attempt_id, storage_key, storage_etag, sha256,
			 byte_size, page_count, original_filename, printed_page_offset, uploaded_by, legal_attested_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			RETURNING id, edition_id, original_filename, byte_size, page_count,
			          printed_page_offset, sha256, uploaded_by, created_at`,
			attempt.SpaceID, attempt.BookID, attempt.EditionID, attempt.ID,
			attempt.StorageKey, etag, attempt.SHA256, attempt.ByteSize,
			pageCount, attempt.OriginalFilename, printedPageOffset,
			attempt.UploadedBy, attempt.LegalAttestedAt).Scan(
			&result.ID, &result.EditionID, &result.OriginalFilename, &result.ByteSize,
			&result.PageCount, &result.PrintedPageOffset, &result.SHA256, &result.UploadedBy,
			&result.CreatedAt,
		); err != nil {
			return err
		}

		tag, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts
			SET state = 'committed', finished_at = clock_timestamp()
			WHERE id = $1 AND state = 'pending'`, attempt.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return httpx.Temporary
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.books SET version = version + 1
			WHERE space_id = $1 AND id = $2`, attempt.SpaceID, attempt.BookID); err != nil {
			return err
		}
		return db.BumpRevision(ctx, tx, attempt.SpaceID)
	})
	if err != nil {
		return EditionPDF{}, policy.Missing(err)
	}
	result.Drive = strings.HasPrefix(etag, "drive:")
	result.CreatedAt = result.CreatedAt.UTC()
	result.MaxChunkBytes = MaxDeliveryChunkBytes
	return result, nil
}

func (s *pgStore) RetirePDF(ctx context.Context, spaceID, bookID, editionID uuid.UUID, sub string) error {
	err := s.database.WithSpaceLock(ctx, spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.Require(ctx, tx, spaceID, sub, policy.Membership)
		if err != nil {
			return err
		}
		var pdfID uuid.UUID
		var uploadedBy string
		err = tx.QueryRow(ctx, `SELECT p.id, p.uploaded_by
			FROM shelf.edition_pdfs p
			JOIN shelf.editions e ON (e.space_id, e.book_id, e.id) = (p.space_id, p.book_id, p.edition_id)
			WHERE p.space_id = $1 AND p.book_id = $2 AND p.edition_id = $3
				AND e.book_active AND p.retiring_at IS NULL
			FOR UPDATE OF p`, spaceID, bookID, editionID).Scan(&pdfID, &uploadedBy)
		if err != nil {
			return err
		}
		if !member.Owner && !member.Flags.Edit && !member.Flags.Trash && uploadedBy != sub {
			return httpx.Forbidden
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.edition_pdfs SET retiring_at = clock_timestamp()
			WHERE id = $1 AND retiring_at IS NULL`, pdfID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.books SET version = version + 1
			WHERE space_id = $1 AND id = $2`, spaceID, bookID); err != nil {
			return err
		}
		return db.BumpRevision(ctx, tx, spaceID)
	})
	if err != nil {
		return policy.Missing(err)
	}
	return nil
}

func isAdmissionLimit(err error) (*admissionLimit, bool) {
	var limit *admissionLimit
	if errors.As(err, &limit) {
		return limit, true
	}
	return nil, false
}

func (s *pgStore) SavePosition(ctx context.Context, spaceID, bookID, editionID, pdfID uuid.UUID, sub string, page int, previous *int) error {
	return policy.Missing(s.database.Transaction(ctx, pgx.TxOptions{}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.Require(ctx, tx, spaceID, sub, policy.Membership); err != nil {
			return err
		}
		var count int
		err := tx.QueryRow(ctx, `
			SELECT p.page_count FROM shelf.edition_pdfs p
			JOIN shelf.editions e ON (e.space_id,e.book_id,e.id)=(p.space_id,p.book_id,p.edition_id)
			WHERE p.space_id=$1 AND p.book_id=$2 AND p.edition_id=$3 AND p.id=$4
			  AND e.book_active AND p.retiring_at IS NULL FOR SHARE OF p`, spaceID, bookID, editionID, pdfID).Scan(&count)
		if err != nil {
			return err
		}
		if page < 1 || page > count {
			return httpx.Invalid("page")
		}
		// Replay a pending device position only if the previous page still matches.
		// Zero means this device had never received a saved position.
		if previous != nil && (*previous < 0 || *previous > count) {
			return httpx.Invalid("previous_page")
		}
		tag, err := tx.Exec(ctx, `
				INSERT INTO shelf.pdf_positions (pdf_id,space_id,user_id,page)
				SELECT $1,$2,$3,$4 WHERE coalesce($5::int,0)=0 OR EXISTS(
				  SELECT FROM shelf.pdf_positions WHERE pdf_id=$1 AND user_id=$3)
				ON CONFLICT (pdf_id,user_id) DO UPDATE SET page=excluded.page, updated_at=now()
				WHERE pdf_positions.page <> excluded.page
				  AND ($5 IS NULL OR pdf_positions.page=$5)`, pdfID, spaceID, sub, page, previous)
		if err == nil && previous != nil && tag.RowsAffected() == 0 {
			var current int
			if err := tx.QueryRow(ctx, `SELECT coalesce((SELECT page FROM shelf.pdf_positions WHERE pdf_id=$1 AND user_id=$2),0)`, pdfID, sub).Scan(&current); err != nil {
				return err
			}
			if current != page {
				return &httpx.Error{Status: 409, Code: "stale_version", Message: "Your reading page changed on another device."}
			}
		}
		return err
	}))
}
