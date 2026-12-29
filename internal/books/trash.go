package books

import (
	"context"
	"net/http"
	"net/url"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// PurgeResult summarizes the impact and outcome of permanently deleting a book.
type PurgeResult struct {
	DeletedBookID   uuid.UUID `json:"deleted_book_id"`
	Title           string    `json:"title"`
	Author          string    `json:"author"`
	AffectedReaders int       `json:"affected_readers"`
	EditionsCount   int       `json:"editions_count"`
	PDFsCount       int       `json:"pdfs_count"`
	WasTrashed      bool      `json:"was_trashed"`
}

func confirmationRequired(count int, hash string) error {
	return &httpx.Error{Status: 409, Code: "confirmation_required", Message: "Confirm the effect on existing reading history.",
		Details: struct {
			AffectedCount int    `json:"affected_count"`
			Digest        string `json:"digest"`
		}{count, hash}}
}

func purgeConfirmationRequired(affectedReaders, editionsCount, pdfsCount int, hash string) error {
	return &httpx.Error{
		Status:  409,
		Code:    "confirmation_required",
		Message: "Confirm permanent global deletion of this book.",
		Details: struct {
			AffectedCount   int    `json:"affected_count"`
			AffectedReaders int    `json:"affected_readers"`
			EditionsCount   int    `json:"editions_count"`
			PDFsCount       int    `json:"pdfs_count"`
			Digest          string `json:"digest"`
		}{
			AffectedCount:   affectedReaders,
			AffectedReaders: affectedReaders,
			EditionsCount:   editionsCount,
			PDFsCount:       pdfsCount,
			Digest:          hash,
		},
	}
}

func (r routes) delete(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version      string `json:"version"`
		Confirmation string `json:"confirmation"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("version"))
		return
	}
	sub := auth.Subject(req.Context())
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		current, err := lockBook(ctx, tx, spaceID, bookID, version, true)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT user_id, version::text, edition_id::text FROM shelf.tracking
			WHERE space_id=$1 AND book_id=$2 AND user_id<>$3 ORDER BY user_id`, spaceID, bookID, sub)
		if err != nil {
			return err
		}
		affected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) ([3]string, error) {
			var entry [3]string
			err := row.Scan(&entry[0], &entry[1], &entry[2])
			return entry, err
		})
		if err != nil {
			return err
		}
		if len(affected) != 0 {
			hash := digest("delete", spaceID, bookID, sub, version, affected)
			if input.Confirmation != hash {
				return confirmationRequired(len(affected), hash)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.books SET deleted_at=now(), deleted_by=$3, version=version+1
			WHERE space_id=$1 AND id=$2`, spaceID, bookID, sub); err != nil {
			return err
		}
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: sub,
			BookID:  &bookID,
			Kind:    activity.KindBookTrashed,
			Payload: map[string]any{
				"title":  strings.TrimSpace(current.metadata.Title),
				"author": strings.TrimSpace(current.metadata.Author),
			},
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) restore(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version  string    `json:"version"`
		Decision *decision `json:"decision"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok || input.Decision != nil && (!input.Decision.valid() || input.Decision.NewAfterDelete) {
		httpx.WriteError(w, req, httpx.Invalid("version", "decision"))
		return
	}
	var book Book
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, member policy.Member) error {
		current, err := lockBook(ctx, tx, spaceID, bookID, version, false)
		if err != nil {
			return err
		}
		id, err := bookIdentity(ctx, tx, spaceID, bookID, current.metadata)
		if err != nil {
			return err
		}
		id.TargetVersion = version
		distinct, err := checkMatches(ctx, tx, spaceID, member, id, bookID, input.Decision, false, true)
		if err != nil {
			return err
		}
		slot := current.slot
		if distinct {
			slot = bookID
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.books SET deleted_at=NULL, deleted_by=NULL, distinct_slot=$3, version=version+1
			WHERE space_id=$1 AND id=$2`, spaceID, bookID, slot)
		if err != nil {
			return err
		}
		if err := activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: auth.Subject(ctx),
			BookID:  &bookID,
			Kind:    activity.KindBookRestored,
		}); err != nil {
			return err
		}
		book, err = loadBook(ctx, tx, spaceID, bookID, true)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, book)
}

func singleVersionParam(raw, name string) (int64, error) {
	values, err := url.ParseQuery(raw)
	if err != nil {
		return 0, httpx.Malformed
	}
	list := values[name]
	if len(list) != 1 {
		return 0, httpx.Invalid(name)
	}
	version, ok := httpx.ParseVersion(list[0], false)
	if !ok {
		return 0, httpx.Invalid(name)
	}
	return version, nil
}

// PurgeTrashedBooks permanently removes the specified soft-deleted books and
// all dependent rows inside the caller's locked space transaction.
func PurgeTrashedBooks(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, bookIDs []uuid.UUID) (int64, error) {
	purged, err := purgeBooks(ctx, tx, spaceID, bookIDs, true)
	return int64(len(purged)), err
}

// PurgeBooks permanently removes the specified books (live or trashed) and all
// dependent rows inside the caller's locked space transaction. Deleting
// editions cascades to shelf.edition_pdfs (triggering shelf.queue_pdf_cleanup
// and shelf.drive_revoke), unreferenced covers are marked retiring_at,
// presence_leases references to purged books are cleared, study_sessions keep
// history with book_id = NULL, and a durable book_purged activity event is
// written with book_id = NULL.
func PurgeBooks(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, bookIDs []uuid.UUID) (int64, error) {
	purged, err := purgeBooks(ctx, tx, spaceID, bookIDs, false)
	return int64(len(purged)), err
}

func purgeBooks(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, bookIDs []uuid.UUID, onlyTrashed bool) ([]PurgeResult, error) {
	if len(bookIDs) == 0 {
		return nil, nil
	}
	rows, err := tx.Query(ctx, `SELECT b.id, b.title, b.author, b.cover_id, NOT b.active,
			(SELECT count(*)::int FROM shelf.editions e WHERE e.space_id = b.space_id AND e.book_id = b.id),
			(SELECT count(*)::int FROM shelf.edition_pdfs p WHERE p.space_id = b.space_id AND p.book_id = b.id AND p.retiring_at IS NULL),
			(SELECT count(DISTINCT t.user_id)::int FROM shelf.tracking t WHERE t.space_id = b.space_id AND t.book_id = b.id)
		FROM shelf.books b
		WHERE b.space_id = $1 AND b.id = ANY($2::uuid[])
		  AND (NOT $3::boolean OR NOT b.active)
		ORDER BY b.id
		FOR UPDATE`, spaceID, db.UUIDArray(bookIDs), onlyTrashed)
	if err != nil {
		return nil, err
	}
	type purgeRow struct {
		result  PurgeResult
		coverID *uuid.UUID
	}
	matched, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (purgeRow, error) {
		var entry purgeRow
		err := row.Scan(
			&entry.result.DeletedBookID,
			&entry.result.Title,
			&entry.result.Author,
			&entry.coverID,
			&entry.result.WasTrashed,
			&entry.result.EditionsCount,
			&entry.result.PDFsCount,
			&entry.result.AffectedReaders,
		)
		return entry, err
	})
	if err != nil || len(matched) == 0 {
		return nil, err
	}
	targetIDs := make([]uuid.UUID, 0, len(matched))
	targetIDStrings := make([]string, 0, len(matched))
	coverSeen := make(map[uuid.UUID]struct{})
	var coverIDs []uuid.UUID
	results := make([]PurgeResult, 0, len(matched))
	for _, entry := range matched {
		targetIDs = append(targetIDs, entry.result.DeletedBookID)
		targetIDStrings = append(targetIDStrings, entry.result.DeletedBookID.String())
		if entry.coverID != nil {
			if _, ok := coverSeen[*entry.coverID]; !ok {
				coverSeen[*entry.coverID] = struct{}{}
				coverIDs = append(coverIDs, *entry.coverID)
			}
		}
		results = append(results, entry.result)
	}
	ids := db.UUIDArray(targetIDs)

	var hasPresenceLeases, hasActivityEvents bool
	if err := tx.QueryRow(ctx, `SELECT to_regclass('shelf.presence_leases') IS NOT NULL,
		to_regclass('shelf.activity_events') IS NOT NULL`).Scan(&hasPresenceLeases, &hasActivityEvents); err != nil {
		return nil, err
	}

	if hasPresenceLeases {
		if _, err := tx.Exec(ctx, `UPDATE shelf.presence_leases
			SET
				state = CASE
					WHEN pose->>'book_id' = ANY($2::text[]) THEN 'browsing'
					ELSE state
				END,
				pose = CASE
					WHEN pose->>'book_id' = ANY($2::text[]) THEN pose - 'book_id' - 'carrying'
					ELSE pose
				END,
				connections = CASE
					WHEN EXISTS (
						SELECT 1 FROM jsonb_each(COALESCE(connections, '{}'::jsonb)) kv
						WHERE kv.key LIKE 'handoff:%' AND kv.value->>'book_id' = ANY($2::text[])
					) THEN COALESCE((
						SELECT jsonb_object_agg(kv.key, kv.value)
						FROM jsonb_each(COALESCE(connections, '{}'::jsonb)) kv
						WHERE NOT (kv.key LIKE 'handoff:%' AND kv.value->>'book_id' = ANY($2::text[]))
					), '{}'::jsonb)
					ELSE connections
				END
			WHERE space_id = $1
			  AND (
				pose->>'book_id' = ANY($2::text[])
				OR EXISTS (
					SELECT 1 FROM jsonb_each(COALESCE(connections, '{}'::jsonb)) kv
					WHERE kv.key LIKE 'handoff:%' AND kv.value->>'book_id' = ANY($2::text[])
				)
			  )`, spaceID, targetIDStrings); err != nil {
			return nil, err
		}
	}

	if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
		WHERE space_id=$1 AND book_id=ANY($2::uuid[])`,
		spaceID, ids); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.tracking
		WHERE space_id=$1 AND book_id=ANY($2::uuid[])`,
		spaceID, ids); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapters
		WHERE edition_id IN (
			SELECT e.id FROM shelf.editions e
			WHERE e.space_id=$1 AND e.book_id=ANY($2::uuid[])
		)`, spaceID, ids); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.editions
		WHERE space_id=$1 AND book_id=ANY($2::uuid[])`, spaceID, ids); err != nil {
		return nil, err
	}
	// Detach trash history before the book FK cascades. Keep the original
	// identifier in the payload, just as for the permanent purge event.
	if hasActivityEvents {
		if _, err := tx.Exec(ctx, `UPDATE shelf.activity_events
			SET payload = payload || jsonb_build_object('deleted_book_id',book_id), book_id=NULL
			WHERE space_id=$1 AND book_id=ANY($2::uuid[]) AND kind='book_trashed'`, spaceID, ids); err != nil {
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.books
		WHERE space_id=$1 AND id=ANY($2::uuid[])`, spaceID, ids); err != nil {
		return nil, err
	}
	if len(coverIDs) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE shelf.covers c
			SET retiring_at = coalesce(c.retiring_at, now())
			WHERE c.space_id=$1 AND c.id=ANY($2::uuid[])
			  AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=c.space_id AND b.cover_id=c.id)`,
			spaceID, db.UUIDArray(coverIDs)); err != nil {
			return nil, err
		}
	}
	if hasActivityEvents {
		actorID := auth.Subject(ctx)
		for _, item := range results {
			if err := activity.Record(ctx, tx, activity.Event{
				SpaceID: spaceID,
				ActorID: actorID,
				BookID:  nil,
				Kind:    activity.KindBookPurged,
				Payload: map[string]any{
					"deleted_book_id":  item.DeletedBookID.String(),
					"title":            strings.TrimSpace(item.Title),
					"author":           strings.TrimSpace(item.Author),
					"editions_count":   item.EditionsCount,
					"pdfs_count":       item.PDFsCount,
					"affected_readers": item.AffectedReaders,
				},
			}); err != nil {
				return nil, err
			}
		}
	}
	return results, nil
}

func (r routes) purge(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version       string `json:"version"`
		ConfirmDigest string `json:"confirm_digest"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("version"))
		return
	}
	sub := auth.Subject(req.Context())
	var summary PurgeResult
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var currentVersion int64
		var affectedReaders, editionsCount, pdfsCount int
		if err := tx.QueryRow(ctx, `SELECT version FROM shelf.books
			WHERE space_id=$1 AND id=$2 FOR UPDATE`, spaceID, bookID).Scan(&currentVersion); err != nil {
			return err
		}
		if currentVersion != version {
			return httpx.Stale(currentVersion)
		}
		if err := tx.QueryRow(ctx, `SELECT
				(SELECT count(DISTINCT user_id)::int FROM shelf.tracking WHERE space_id=$1 AND book_id=$2),
				(SELECT count(*)::int FROM shelf.editions WHERE space_id=$1 AND book_id=$2),
				(SELECT count(*)::int FROM shelf.edition_pdfs WHERE space_id=$1 AND book_id=$2 AND retiring_at IS NULL)`,
			spaceID, bookID).Scan(&affectedReaders, &editionsCount, &pdfsCount); err != nil {
			return err
		}
		hash := digest("purge", spaceID, bookID, version, sub, affectedReaders, editionsCount, pdfsCount)
		if input.ConfirmDigest != hash {
			return purgeConfirmationRequired(affectedReaders, editionsCount, pdfsCount, hash)
		}
		purged, err := purgeBooks(ctx, tx, spaceID, []uuid.UUID{bookID}, false)
		if err != nil {
			return err
		}
		if len(purged) != 1 {
			return pgx.ErrNoRows
		}
		summary = purged[0]
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, summary)
}

func (r routes) permanentlyDelete(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, err := singleVersionParam(req.URL.RawQuery, "version")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		if _, err := lockBook(ctx, tx, spaceID, bookID, version, false); err != nil {
			return err
		}
		deleted, err := PurgeTrashedBooks(ctx, tx, spaceID, []uuid.UUID{bookID})
		if err != nil {
			return err
		}
		if deleted != 1 {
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

func (r routes) emptyTrash(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	revision, err := singleVersionParam(req.URL.RawQuery, "revision")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, current int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		if current != revision {
			return httpx.Stale(current)
		}
		rows, err := tx.Query(ctx, `SELECT id FROM shelf.books WHERE space_id=$1 AND NOT active ORDER BY id FOR UPDATE`, spaceID)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil || len(ids) == 0 {
			return err
		}
		deleted, err := PurgeTrashedBooks(ctx, tx, spaceID, ids)
		if err != nil || deleted == 0 {
			return err
		}
		return db.BumpRevision(ctx, tx, spaceID)
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
