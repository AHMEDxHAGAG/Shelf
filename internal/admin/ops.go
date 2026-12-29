package admin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/pdfs"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type BookSummary struct {
	ID           uuid.UUID  `json:"id"`
	SpaceID      uuid.UUID  `json:"space_id"`
	SpaceName    string     `json:"space_name"`
	Title        string     `json:"title"`
	Author       string     `json:"author"`
	OLWorkID     *string    `json:"ol_work_id"`
	CoverURL     *string    `json:"cover_url"`
	CreatedBy    string     `json:"created_by"`
	CreatedAt    time.Time  `json:"created_at"`
	DeletedAt    *time.Time `json:"deleted_at"`
	EditionCount int64      `json:"edition_count"`
	ChapterCount int64      `json:"chapter_count"`
	PDFCount     int64      `json:"pdf_count"`
	PDFBytes     int64      `json:"pdf_bytes"`
	ReaderCount  int64      `json:"reader_count"`
	Version      string     `json:"version"`
}

type BookListResponse struct {
	Items      []BookSummary `json:"items"`
	NextCursor *string       `json:"next_cursor"`
}

const bookSummarySelect = `SELECT
	b.id, b.space_id, s.name, b.title, b.author, b.ol_work_id,
	c.public_url, b.created_by, b.created_at, b.deleted_at,
	(SELECT count(*) FROM shelf.editions e WHERE e.space_id = b.space_id AND e.book_id = b.id),
	(SELECT count(*) FROM shelf.chapters ch JOIN shelf.editions e ON e.id = ch.edition_id
		WHERE e.space_id = b.space_id AND e.book_id = b.id AND ch.retired_at IS NULL),
	(SELECT count(*) FROM shelf.edition_pdfs ep WHERE ep.space_id = b.space_id AND ep.book_id = b.id AND ep.retiring_at IS NULL),
	(SELECT coalesce(sum(ep.byte_size), 0) FROM shelf.edition_pdfs ep WHERE ep.space_id = b.space_id AND ep.book_id = b.id AND ep.retiring_at IS NULL),
	(SELECT count(DISTINCT t.user_id) FROM shelf.tracking t WHERE t.space_id = b.space_id AND t.book_id = b.id),
	b.version::text
	FROM shelf.books b
	JOIN shelf.spaces s ON s.id = b.space_id
	LEFT JOIN shelf.covers c ON (c.space_id, c.id) = (b.space_id, b.cover_id)`

func scanBookSummary(row pgx.Row) (BookSummary, error) {
	var b BookSummary
	err := row.Scan(
		&b.ID, &b.SpaceID, &b.SpaceName, &b.Title, &b.Author, &b.OLWorkID,
		&b.CoverURL, &b.CreatedBy, &b.CreatedAt, &b.DeletedAt,
		&b.EditionCount, &b.ChapterCount, &b.PDFCount, &b.PDFBytes, &b.ReaderCount, &b.Version,
	)
	b.CreatedAt = b.CreatedAt.UTC()
	if b.DeletedAt != nil {
		t := b.DeletedAt.UTC()
		b.DeletedAt = &t
	}
	return b, err
}

func (r routes) listBooks(w http.ResponseWriter, req *http.Request) {
	values, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	q, ok := cleanSearchQuery(values.Get("q"))
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("q"))
		return
	}
	status := values.Get("status")
	if status == "" {
		status = "all"
	}
	switch status {
	case "all", "live", "trashed":
	default:
		httpx.WriteError(w, req, httpx.Invalid("status"))
		return
	}
	var spaceFilter *uuid.UUID
	if rawSpace := strings.TrimSpace(values.Get("space_id")); rawSpace != "" {
		parsed, ok := httpx.ParseUUID(rawSpace)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("space_id"))
			return
		}
		spaceFilter = &parsed
	}
	spaceScope := ""
	if spaceFilter != nil {
		spaceScope = spaceFilter.String()
	}
	scope := httpx.CursorScope("admin_books", status, spaceScope, strings.ToLower(q))
	limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, 25, 100, scope)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var afterAt *time.Time
	afterID := uuid.Nil
	if hasCursor {
		parsedID, ok := httpx.ParseUUID(after.ID)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("cursor"))
			return
		}
		at := after.At
		afterAt = &at
		afterID = parsedID
	}
	var pattern *string
	if q != "" {
		p := likePattern(q)
		pattern = &p
	}

	out := BookListResponse{Items: []BookSummary{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, bookSummarySelect+`
			WHERE ($1::uuid IS NULL OR b.space_id = $1)
			  AND ($2 = 'all'
			       OR ($2 = 'live' AND b.active)
			       OR ($2 = 'trashed' AND NOT b.active))
			  AND ($3::text IS NULL
			       OR b.title ILIKE $3 ESCAPE '\'
			       OR b.author ILIKE $3 ESCAPE '\'
			       OR coalesce(b.ol_work_id, '') ILIKE $3 ESCAPE '\'
			       OR s.name ILIKE $3 ESCAPE '\'
			       OR EXISTS (SELECT 1 FROM shelf.editions e WHERE e.space_id = b.space_id AND e.book_id = b.id AND coalesce(e.isbn13, '') ILIKE $3 ESCAPE '\'))
			  AND ($4::timestamptz IS NULL OR (b.created_at, b.id) < ($4, $5))
			ORDER BY b.created_at DESC, b.id DESC
			LIMIT $6`, spaceFilter, status, pattern, afterAt, afterID, limit+1)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (BookSummary, error) {
			return scanBookSummary(row)
		})
		if err != nil {
			return err
		}
		if len(items) > limit {
			items = items[:limit]
			last := items[len(items)-1]
			cur := httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.CreatedAt,
				ID:    last.ID.String(),
			})
			out.NextCursor = &cur
		}
		out.Items = items
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (r routes) deleteBook(w http.ResponseWriter, req *http.Request) {
	bookID, err := httpx.PathUUID(req, "bookId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	values, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	reason, okReason := cleanOptionalText(values.Get("reason"), maxReasonRunes)
	if !okReason {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	var expectedSpace *uuid.UUID
	if raw := strings.TrimSpace(values.Get("space_id")); raw != "" {
		parsed, ok := httpx.ParseUUID(raw)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("space_id"))
			return
		}
		expectedSpace = &parsed
	}
	confirm := strings.TrimSpace(values.Get("confirm"))

	var spaceID uuid.UUID
	lookupCtx, cancel := context.WithTimeout(req.Context(), db.Timeout)
	err = r.database.QueryRow(lookupCtx, "SELECT space_id FROM shelf.books WHERE id = $1", bookID).Scan(&spaceID)
	cancel()
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.WriteError(w, req, httpx.Unavailable)
		return
	}
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if expectedSpace != nil && *expectedSpace != spaceID {
		httpx.WriteError(w, req, httpx.Unavailable)
		return
	}

	actor := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		var title, author string
		var coverID *uuid.UUID
		var editionsCount, pdfsCount, affectedReaders int64
		if err := tx.QueryRow(ctx, `SELECT b.title, b.author, b.cover_id,
				(SELECT count(*) FROM shelf.editions e WHERE e.space_id = b.space_id AND e.book_id = b.id),
				(SELECT count(*) FROM shelf.edition_pdfs ep WHERE ep.space_id = b.space_id AND ep.book_id = b.id AND ep.retiring_at IS NULL),
				(SELECT count(DISTINCT t.user_id) FROM shelf.tracking t WHERE t.space_id = b.space_id AND t.book_id = b.id)
			FROM shelf.books b
			WHERE b.space_id = $1 AND b.id = $2
			FOR UPDATE`, spaceID, bookID).Scan(&title, &author, &coverID, &editionsCount, &pdfsCount, &affectedReaders); err != nil {
			return err
		}
		if confirm != bookID.String() {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "confirmation_required",
				Message: "Confirm permanent deletion by passing the book ID in confirm.",
				Details: map[string]any{
					"book_id":          bookID.String(),
					"space_id":         spaceID.String(),
					"title":            title,
					"affected_readers": affectedReaders,
					"editions_count":   editionsCount,
					"pdfs_count":       pdfsCount,
				},
			}
		}

		// Delete dependent rows in FK-safe order. Deleting edition_pdfs fires
		// shelf.queue_pdf_cleanup and shelf.drive_revoke triggers.
		for _, stmt := range []string{
			"DELETE FROM shelf.pdf_annotations WHERE space_id = $1 AND pdf_id IN (SELECT id FROM shelf.edition_pdfs WHERE space_id = $1 AND book_id = $2)",
			"DELETE FROM shelf.chapter_checks WHERE space_id = $1 AND book_id = $2",
			"DELETE FROM shelf.tracking WHERE space_id = $1 AND book_id = $2",
			"DELETE FROM shelf.edition_pdfs WHERE space_id = $1 AND book_id = $2",
			"DELETE FROM shelf.chapters WHERE edition_id IN (SELECT id FROM shelf.editions WHERE space_id = $1 AND book_id = $2)",
			"DELETE FROM shelf.editions WHERE space_id = $1 AND book_id = $2",
			"DELETE FROM shelf.books WHERE space_id = $1 AND id = $2",
		} {
			if _, err := tx.Exec(ctx, stmt, spaceID, bookID); err != nil {
				return err
			}
		}
		if coverID != nil {
			if _, err := tx.Exec(ctx, `UPDATE shelf.covers c
				SET retiring_at = coalesce(c.retiring_at, now())
				WHERE c.space_id = $1 AND c.id = $2
				  AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id = c.space_id AND b.cover_id = c.id)`,
				spaceID, *coverID); err != nil {
				return err
			}
		}
		if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
			return err
		}
		return recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.book_purged",
			TargetType: "book",
			TargetID:   strPtr(bookID.String()),
			Reason:     reason,
			Metadata: map[string]any{
				"space_id":         spaceID.String(),
				"title":            title,
				"author":           author,
				"editions_count":   editionsCount,
				"pdfs_count":       pdfsCount,
				"affected_readers": affectedReaders,
			},
			IPHash: hashClientIP(req),
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type OrphanPDFAttempt struct {
	ID         uuid.UUID  `json:"id"`
	SpaceID    uuid.UUID  `json:"space_id"`
	SpaceName  *string    `json:"space_name"`
	StorageKey string     `json:"storage_key"`
	ByteSize   int64      `json:"byte_size"`
	State      string     `json:"state"`
	ExpiresAt  time.Time  `json:"expires_at"`
	FinishedAt *time.Time `json:"finished_at"`
}

type OrphanCoverAttempt struct {
	ID             uuid.UUID  `json:"id"`
	SpaceID        uuid.UUID  `json:"space_id"`
	SpaceName      *string    `json:"space_name"`
	BlobPath       *string    `json:"blob_path"`
	ReservedBytes  int64      `json:"reserved_bytes"`
	State          string     `json:"state"`
	LeaseExpiresAt time.Time  `json:"lease_expires_at"`
	FinishedAt     *time.Time `json:"finished_at"`
}

type RetiringCover struct {
	ID         uuid.UUID  `json:"id"`
	SpaceID    uuid.UUID  `json:"space_id"`
	SpaceName  string     `json:"space_name"`
	BlobPath   string     `json:"blob_path"`
	Bytes      int64      `json:"bytes"`
	CreatedAt  time.Time  `json:"created_at"`
	RetiringAt *time.Time `json:"retiring_at"`
}

type StorageOrphansResponse struct {
	PDFAttemptsCount       int64                `json:"pdf_attempts_count"`
	CoverAttemptsCount     int64                `json:"cover_attempts_count"`
	RetiringCoversCount    int64                `json:"retiring_covers_count"`
	ExpiredLeasesCount     int64                `json:"expired_leases_count"`
	PDFStorageConfigured   bool                 `json:"pdf_storage_configured"`
	CoverStorageConfigured bool                 `json:"cover_storage_configured"`
	PDFAttempts            []OrphanPDFAttempt   `json:"pdf_attempts"`
	CoverAttempts          []OrphanCoverAttempt `json:"cover_attempts"`
	RetiringCovers         []RetiringCover      `json:"retiring_covers"`
}

func (r routes) storageOrphans(w http.ResponseWriter, req *http.Request) {
	out := StorageOrphansResponse{
		PDFStorageConfigured:   r.deps.DeletePDF != nil,
		CoverStorageConfigured: r.deps.DeleteCover != nil,
		PDFAttempts:            []OrphanPDFAttempt{},
		CoverAttempts:          []OrphanCoverAttempt{},
		RetiringCovers:         []RetiringCover{},
	}
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT
			(SELECT count(*) FROM shelf.pdf_upload_attempts WHERE state = 'cleanup_needed' OR (state = 'pending' AND expires_at <= now())),
			(SELECT count(*) FROM shelf.cover_attempts WHERE state = 'cleanup_needed' OR (state = 'pending' AND lease_expires_at <= now())),
			(SELECT count(*) FROM shelf.covers c WHERE c.retiring_at IS NOT NULL OR (c.created_at < now() - interval '24 hours' AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id = c.space_id AND b.cover_id = c.id))),
			(SELECT count(*) FROM shelf.presence_leases WHERE expires_at <= now() - interval '2 minutes')`).
			Scan(&out.PDFAttemptsCount, &out.CoverAttemptsCount, &out.RetiringCoversCount, &out.ExpiredLeasesCount); err != nil {
			return err
		}

		pRows, err := tx.Query(ctx, `SELECT a.id, a.space_id, s.name, a.storage_key, a.byte_size, a.state, a.expires_at, a.finished_at
			FROM shelf.pdf_upload_attempts a
			LEFT JOIN shelf.spaces s ON s.id = a.space_id
			WHERE a.state = 'cleanup_needed' OR (a.state = 'pending' AND a.expires_at <= now())
			ORDER BY a.expires_at ASC, a.id ASC
			LIMIT 100`)
		if err != nil {
			return err
		}
		out.PDFAttempts, err = pgx.CollectRows(pRows, func(row pgx.CollectableRow) (OrphanPDFAttempt, error) {
			var item OrphanPDFAttempt
			err := row.Scan(&item.ID, &item.SpaceID, &item.SpaceName, &item.StorageKey, &item.ByteSize, &item.State, &item.ExpiresAt, &item.FinishedAt)
			item.ExpiresAt = item.ExpiresAt.UTC()
			if item.FinishedAt != nil {
				t := item.FinishedAt.UTC()
				item.FinishedAt = &t
			}
			return item, err
		})
		if err != nil {
			return err
		}

		cRows, err := tx.Query(ctx, `SELECT a.id, a.space_id, s.name, a.blob_path, a.reserved_bytes, a.state, a.lease_expires_at, a.finished_at
			FROM shelf.cover_attempts a
			LEFT JOIN shelf.spaces s ON s.id = a.space_id
			WHERE a.state = 'cleanup_needed' OR (a.state = 'pending' AND a.lease_expires_at <= now())
			ORDER BY a.lease_expires_at ASC, a.id ASC
			LIMIT 100`)
		if err != nil {
			return err
		}
		out.CoverAttempts, err = pgx.CollectRows(cRows, func(row pgx.CollectableRow) (OrphanCoverAttempt, error) {
			var item OrphanCoverAttempt
			err := row.Scan(&item.ID, &item.SpaceID, &item.SpaceName, &item.BlobPath, &item.ReservedBytes, &item.State, &item.LeaseExpiresAt, &item.FinishedAt)
			item.LeaseExpiresAt = item.LeaseExpiresAt.UTC()
			if item.FinishedAt != nil {
				t := item.FinishedAt.UTC()
				item.FinishedAt = &t
			}
			return item, err
		})
		if err != nil {
			return err
		}

		rRows, err := tx.Query(ctx, `SELECT c.id, c.space_id, s.name, c.blob_path, c.bytes, c.created_at, c.retiring_at
			FROM shelf.covers c
			JOIN shelf.spaces s ON s.id = c.space_id
			WHERE c.retiring_at IS NOT NULL
			   OR (c.created_at < now() - interval '24 hours' AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id = c.space_id AND b.cover_id = c.id))
			ORDER BY c.created_at ASC, c.id ASC
			LIMIT 100`)
		if err != nil {
			return err
		}
		out.RetiringCovers, err = pgx.CollectRows(rRows, func(row pgx.CollectableRow) (RetiringCover, error) {
			var item RetiringCover
			err := row.Scan(&item.ID, &item.SpaceID, &item.SpaceName, &item.BlobPath, &item.Bytes, &item.CreatedAt, &item.RetiringAt)
			item.CreatedAt = item.CreatedAt.UTC()
			if item.RetiringAt != nil {
				t := item.RetiringAt.UTC()
				item.RetiringAt = &t
			}
			return item, err
		})
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

type StorageCleanupResponse struct {
	Scope                     string   `json:"scope"`
	DryRun                    bool     `json:"dry_run"`
	Limit                     int      `json:"limit"`
	PDFsTargeted              int      `json:"pdfs_targeted"`
	PDFsCleaned               int      `json:"pdfs_cleaned"`
	PDFStorageUnconfigured    bool     `json:"pdf_storage_unconfigured"`
	CoversTargeted            int      `json:"covers_targeted"`
	CoversCleaned             int      `json:"covers_cleaned"`
	CoverStorageUnconfigured  bool     `json:"cover_storage_unconfigured"`
	LeasesTargeted            int64    `json:"leases_targeted"`
	LeasesPruned              int64    `json:"leases_pruned"`
	Errors                    []string `json:"errors"`
}

func (r routes) storageCleanup(w http.ResponseWriter, req *http.Request) {
	var input struct {
		Scope  string `json:"scope"`
		DryRun *bool  `json:"dry_run"`
		Limit  *int   `json:"limit"`
		Reason string `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	scope := input.Scope
	if scope == "" {
		scope = "all"
	}
	switch scope {
	case "all", "pdfs", "covers", "leases":
	default:
		httpx.WriteError(w, req, httpx.Invalid("scope"))
		return
	}
	dryRun := true
	if input.DryRun != nil {
		dryRun = *input.DryRun
	}
	limit := 25
	if input.Limit != nil {
		if *input.Limit < 1 || *input.Limit > 100 {
			httpx.WriteError(w, req, httpx.Invalid("limit"))
			return
		}
		limit = *input.Limit
	}
	reason, okReason := cleanOptionalText(input.Reason, maxReasonRunes)
	if !okReason {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}

	out := StorageCleanupResponse{
		Scope:  scope,
		DryRun: dryRun,
		Limit:  limit,
		Errors: []string{},
	}
	appendErr := func(msg string) {
		if len(out.Errors) < 10 {
			out.Errors = append(out.Errors, msg)
		}
	}
	ctx := req.Context()

	if scope == "all" || scope == "pdfs" {
		rows, err := r.database.Query(ctx, `SELECT id FROM shelf.pdf_upload_attempts
			WHERE state = 'cleanup_needed' OR (state = 'pending' AND expires_at <= now())
			ORDER BY expires_at ASC, id ASC LIMIT $1`, limit)
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		out.PDFsTargeted = len(ids)
		if !dryRun && len(ids) > 0 {
			if r.deps.DeletePDF == nil {
				out.PDFStorageUnconfigured = true
			} else {
				for _, id := range ids {
					removed, err := pdfs.CleanupAttempt(ctx, r.database, r.deps.DeletePDF, id)
					if err != nil {
						appendErr("pdf " + id.String() + ": " + err.Error())
					} else if removed {
						out.PDFsCleaned++
					}
				}
			}
		}
	}

	if scope == "all" || scope == "covers" {
		rows, err := r.database.Query(ctx, `SELECT id FROM shelf.cover_attempts
			WHERE state = 'cleanup_needed' OR (state = 'pending' AND lease_expires_at <= now())
			ORDER BY lease_expires_at ASC, id ASC LIMIT $1`, limit)
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		out.CoversTargeted = len(ids)
		if !dryRun && len(ids) > 0 {
			if r.deps.DeleteCover == nil {
				out.CoverStorageUnconfigured = true
			} else {
				for _, id := range ids {
					removed, err := covers.CleanupAttempt(ctx, r.database, r.deps.DeleteCover, id)
					if err != nil {
						appendErr("cover " + id.String() + ": " + err.Error())
					} else if removed {
						out.CoversCleaned++
					}
				}
			}
		}
	}

	if scope == "all" || scope == "leases" {
		if err := r.database.QueryRow(ctx, `SELECT count(*) FROM shelf.presence_leases
			WHERE expires_at <= now() - interval '2 minutes'`).Scan(&out.LeasesTargeted); err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		if !dryRun && out.LeasesTargeted > 0 {
			tag, err := r.database.Exec(ctx, `WITH doomed AS (
				SELECT ctid FROM shelf.presence_leases
				WHERE expires_at <= now() - interval '2 minutes'
				ORDER BY expires_at ASC
				LIMIT $1
				FOR UPDATE SKIP LOCKED
			)
			DELETE FROM shelf.presence_leases pl USING doomed d WHERE pl.ctid = d.ctid`, limit)
			if err != nil {
				appendErr("leases: " + err.Error())
			} else {
				out.LeasesPruned = tag.RowsAffected()
			}
		}
	}

	actor := auth.Subject(ctx)
	if err := recordAudit(ctx, r.database, auditEntry{
		ActorID:    actor,
		Action:     "admin.storage_cleanup_run",
		TargetType: "storage",
		TargetID:   strPtr(scope),
		Reason:     reason,
		Metadata: map[string]any{
			"dry_run":        out.DryRun,
			"limit":          out.Limit,
			"pdfs_cleaned":   out.PDFsCleaned,
			"covers_cleaned": out.CoversCleaned,
			"leases_pruned":  out.LeasesPruned,
			"error_count":    len(out.Errors),
		},
		IPHash: hashClientIP(req),
	}); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

type TocBySource struct {
	OL     int64 `json:"ol"`
	Paste  int64 `json:"paste"`
	Manual int64 `json:"manual"`
}

type SpaceTocSummary struct {
	SpaceID            uuid.UUID `json:"space_id"`
	SpaceName          string    `json:"space_name"`
	TotalEditions      int64     `json:"total_editions"`
	EditionsWithToc    int64     `json:"editions_with_toc"`
	EditionsMissingToc int64     `json:"editions_missing_toc"`
	CoveragePct        float64   `json:"coverage_pct"`
}

type TocSummaryResponse struct {
	TotalEditions      int64             `json:"total_editions"`
	EditionsWithToc    int64             `json:"editions_with_toc"`
	EditionsMissingToc int64             `json:"editions_missing_toc"`
	CoveragePct        float64           `json:"coverage_pct"`
	BySource           TocBySource       `json:"by_source"`
	Spaces             []SpaceTocSummary `json:"spaces"`
}

func (r routes) tocSummary(w http.ResponseWriter, req *http.Request) {
	out := TocSummaryResponse{Spaces: []SpaceTocSummary{}}
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT
				count(*),
				count(*) FILTER (WHERE has_toc),
				count(*) FILTER (WHERE NOT has_toc),
				count(*) FILTER (WHERE toc_source = 'ol'),
				count(*) FILTER (WHERE toc_source = 'paste'),
				count(*) FILTER (WHERE toc_source = 'manual')
			FROM (
				SELECT e.toc_source,
					EXISTS (SELECT 1 FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL) AS has_toc
				FROM shelf.editions e
				JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
				WHERE b.active
			) t`).Scan(
			&out.TotalEditions, &out.EditionsWithToc, &out.EditionsMissingToc,
			&out.BySource.OL, &out.BySource.Paste, &out.BySource.Manual,
		); err != nil {
			return err
		}
		if out.TotalEditions > 0 {
			out.CoveragePct = round1(float64(out.EditionsWithToc) * 100.0 / float64(out.TotalEditions))
		}
		rows, err := tx.Query(ctx, `SELECT s.id, s.name,
				count(e.id),
				count(e.id) FILTER (WHERE EXISTS (SELECT 1 FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL)),
				count(e.id) FILTER (WHERE NOT EXISTS (SELECT 1 FROM shelf.chapters c WHERE c.edition_id = e.id AND c.retired_at IS NULL))
			FROM shelf.spaces s
			LEFT JOIN shelf.books b ON b.space_id = s.id AND b.active
			LEFT JOIN shelf.editions e ON e.space_id = b.space_id AND e.book_id = b.id
			GROUP BY s.id, s.name
			ORDER BY 5 DESC, 3 DESC, s.name ASC
			LIMIT 100`)
		if err != nil {
			return err
		}
		out.Spaces, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (SpaceTocSummary, error) {
			var sp SpaceTocSummary
			err := row.Scan(&sp.SpaceID, &sp.SpaceName, &sp.TotalEditions, &sp.EditionsWithToc, &sp.EditionsMissingToc)
			if sp.TotalEditions > 0 {
				sp.CoveragePct = round1(float64(sp.EditionsWithToc) * 100.0 / float64(sp.TotalEditions))
			}
			return sp, err
		})
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

type AuditLogEntry struct {
	ID         string          `json:"id"`
	ActorID    string          `json:"actor_id"`
	ActorName  string          `json:"actor_name"`
	ActorEmail *string         `json:"actor_email"`
	Action     string          `json:"action"`
	TargetType string          `json:"target_type"`
	TargetID   *string         `json:"target_id"`
	Reason     string          `json:"reason"`
	Metadata   json.RawMessage `json:"metadata"`
	IPHash     *string         `json:"ip_hash"`
	CreatedAt  time.Time       `json:"created_at"`
}

type AuditLogResponse struct {
	Items      []AuditLogEntry `json:"items"`
	NextCursor *string         `json:"next_cursor"`
}

func (r routes) listAuditLog(w http.ResponseWriter, req *http.Request) {
	values, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	actorFilter, okActor := cleanOptionalText(values.Get("actor_id"), 256)
	actionFilter, okAction := cleanOptionalText(values.Get("action"), 100)
	targetTypeFilter, okTT := cleanOptionalText(values.Get("target_type"), 64)
	targetIDFilter, okTI := cleanOptionalText(values.Get("target_id"), 256)
	q, okQ := cleanSearchQuery(values.Get("q"))
	if !okActor || !okAction || !okTT || !okTI || !okQ {
		httpx.WriteError(w, req, httpx.Invalid("filter"))
		return
	}
	scope := httpx.CursorScope("admin_audit", actorFilter, actionFilter, targetTypeFilter, targetIDFilter, strings.ToLower(q))
	limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, 50, 100, scope)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var afterID *int64
	if hasCursor {
		parsed, err := strconv.ParseInt(after.ID, 10, 64)
		if err != nil || parsed <= 0 {
			httpx.WriteError(w, req, httpx.Invalid("cursor"))
			return
		}
		afterID = &parsed
	}
	var pattern *string
	if q != "" {
		p := likePattern(q)
		pattern = &p
	}

	out := AuditLogResponse{Items: []AuditLogEntry{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT a.id, a.actor_id, p.display_name, p.email,
				a.action, a.target_type, a.target_id, a.reason, a.metadata, a.ip_hash, a.created_at
			FROM shelf.admin_audit_log a
			JOIN shelf.profiles p ON p.id = a.actor_id
			WHERE ($1 = '' OR a.actor_id = $1)
			  AND ($2 = '' OR a.action = $2)
			  AND ($3 = '' OR a.target_type = $3)
			  AND ($4 = '' OR a.target_id = $4)
			  AND ($5::text IS NULL
			       OR a.action ILIKE $5 ESCAPE '\'
			       OR a.reason ILIKE $5 ESCAPE '\'
			       OR coalesce(a.target_id, '') ILIKE $5 ESCAPE '\'
			       OR p.display_name ILIKE $5 ESCAPE '\'
			       OR coalesce(p.email, '') ILIKE $5 ESCAPE '\')
			  AND ($6::bigint IS NULL OR a.id < $6)
			ORDER BY a.id DESC
			LIMIT $7`, actorFilter, actionFilter, targetTypeFilter, targetIDFilter, pattern, afterID, limit+1)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (AuditLogEntry, error) {
			var e AuditLogEntry
			var id int64
			var meta []byte
			err := row.Scan(&id, &e.ActorID, &e.ActorName, &e.ActorEmail,
				&e.Action, &e.TargetType, &e.TargetID, &e.Reason, &meta, &e.IPHash, &e.CreatedAt)
			e.ID = strconv.FormatInt(id, 10)
			if len(meta) == 0 {
				e.Metadata = json.RawMessage(`{}`)
			} else {
				e.Metadata = json.RawMessage(meta)
			}
			e.CreatedAt = e.CreatedAt.UTC()
			return e, err
		})
		if err != nil {
			return err
		}
		if len(items) > limit {
			items = items[:limit]
			last := items[len(items)-1]
			cur := httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.CreatedAt,
				ID:    last.ID,
			})
			out.NextCursor = &cur
		}
		out.Items = items
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

type PlatformSettings struct {
	SignupsEnabled      bool      `json:"signups_enabled"`
	InvitesEnabled      bool      `json:"invites_enabled"`
	PublicSpacesEnabled bool      `json:"public_spaces_enabled"`
	MaintenanceBanner   string    `json:"maintenance_banner"`
	UpdatedBy           *string   `json:"updated_by"`
	UpdatedAt           time.Time `json:"updated_at"`
}

func scanSettings(row pgx.Row) (PlatformSettings, error) {
	var s PlatformSettings
	err := row.Scan(&s.SignupsEnabled, &s.InvitesEnabled, &s.PublicSpacesEnabled, &s.MaintenanceBanner, &s.UpdatedBy, &s.UpdatedAt)
	s.UpdatedAt = s.UpdatedAt.UTC()
	return s, err
}

func (r routes) getSettings(w http.ResponseWriter, req *http.Request) {
	var settings PlatformSettings
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		settings, err = scanSettings(tx.QueryRow(ctx, `SELECT signups_enabled, invites_enabled, public_spaces_enabled, maintenance_banner, updated_by, updated_at
			FROM shelf.platform_settings WHERE id = true`))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, settings)
}

func (r routes) updateSettings(w http.ResponseWriter, req *http.Request) {
	var input struct {
		SignupsEnabled      *bool   `json:"signups_enabled"`
		InvitesEnabled      *bool   `json:"invites_enabled"`
		PublicSpacesEnabled *bool   `json:"public_spaces_enabled"`
		MaintenanceBanner   *string `json:"maintenance_banner"`
		Reason              string  `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	reason, okReason := cleanOptionalText(input.Reason, maxReasonRunes)
	if !okReason {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	var nextBanner string
	if input.MaintenanceBanner != nil {
		cleaned, ok := cleanOptionalText(*input.MaintenanceBanner, maxBannerRunes)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("maintenance_banner"))
			return
		}
		nextBanner = cleaned
	}

	actor := auth.Subject(req.Context())
	var settings PlatformSettings
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		prev, err := scanSettings(tx.QueryRow(ctx, `SELECT signups_enabled, invites_enabled, public_spaces_enabled, maintenance_banner, updated_by, updated_at
			FROM shelf.platform_settings WHERE id = true FOR UPDATE`))
		if err != nil {
			return err
		}
		next := prev
		if input.SignupsEnabled != nil {
			next.SignupsEnabled = *input.SignupsEnabled
		}
		if input.InvitesEnabled != nil {
			next.InvitesEnabled = *input.InvitesEnabled
		}
		if input.PublicSpacesEnabled != nil {
			next.PublicSpacesEnabled = *input.PublicSpacesEnabled
		}
		if input.MaintenanceBanner != nil {
			next.MaintenanceBanner = nextBanner
		}
		settings, err = scanSettings(tx.QueryRow(ctx, `UPDATE shelf.platform_settings
			SET signups_enabled = $1, invites_enabled = $2, public_spaces_enabled = $3,
			    maintenance_banner = $4, updated_by = $5, updated_at = clock_timestamp()
			WHERE id = true
			RETURNING signups_enabled, invites_enabled, public_spaces_enabled, maintenance_banner, updated_by, updated_at`,
			next.SignupsEnabled, next.InvitesEnabled, next.PublicSpacesEnabled, next.MaintenanceBanner, actor))
		if err != nil {
			return err
		}
		return recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.settings_updated",
			TargetType: "settings",
			TargetID:   strPtr("platform"),
			Reason:     reason,
			Metadata: map[string]any{
				"before": map[string]any{
					"signups_enabled":       prev.SignupsEnabled,
					"invites_enabled":       prev.InvitesEnabled,
					"public_spaces_enabled": prev.PublicSpacesEnabled,
					"maintenance_banner":    prev.MaintenanceBanner,
				},
				"after": map[string]any{
					"signups_enabled":       settings.SignupsEnabled,
					"invites_enabled":       settings.InvitesEnabled,
					"public_spaces_enabled": settings.PublicSpacesEnabled,
					"maintenance_banner":    settings.MaintenanceBanner,
				},
			},
			IPHash: hashClientIP(req),
		})
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, settings)
}
