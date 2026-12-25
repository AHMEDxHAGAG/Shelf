package books

import (
	"context"
	"net/http"
	"net/url"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func confirmationRequired(count int, hash string) error {
	return &httpx.Error{Status: 409, Code: "confirmation_required", Message: "Confirm the effect on existing reading history.",
		Details: struct {
			AffectedCount int    `json:"affected_count"`
			Digest        string `json:"digest"`
		}{count, hash}}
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
		if _, err := lockBook(ctx, tx, spaceID, bookID, version, true); err != nil {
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
		_, err = tx.Exec(ctx, `UPDATE shelf.books SET deleted_at=now(), deleted_by=$3, version=version+1
			WHERE space_id=$1 AND id=$2`, spaceID, bookID, sub)
		return err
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
// all dependent rows inside the caller's locked space transaction. Deleting
// editions cascades to shelf.edition_pdfs (triggering shelf.queue_pdf_cleanup),
// and any covers left unreferenced across the entire space are marked
// retiring_at so maintenance cleans them up on its next sweep.
func PurgeTrashedBooks(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID, bookIDs []uuid.UUID) (int64, error) {
	if len(bookIDs) == 0 {
		return 0, nil
	}
	ids := db.UUIDArray(bookIDs)
	rows, err := tx.Query(ctx, `SELECT DISTINCT cover_id FROM shelf.books
		WHERE space_id=$1 AND id=ANY($2::uuid[]) AND NOT active AND cover_id IS NOT NULL`, spaceID, ids)
	if err != nil {
		return 0, err
	}
	coverIDs, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
		WHERE space_id=$1 AND book_id=ANY($2::uuid[])
		  AND EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=$1 AND b.id=chapter_checks.book_id AND NOT b.active)`,
		spaceID, ids); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.tracking
		WHERE space_id=$1 AND book_id=ANY($2::uuid[])
		  AND EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=$1 AND b.id=tracking.book_id AND NOT b.active)`,
		spaceID, ids); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapters
		WHERE edition_id IN (
			SELECT e.id FROM shelf.editions e
			JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
			WHERE e.space_id=$1 AND e.book_id=ANY($2::uuid[]) AND NOT b.active
		)`, spaceID, ids); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM shelf.editions e
		USING shelf.books b
		WHERE (b.space_id, b.id) = (e.space_id, e.book_id)
		  AND e.space_id=$1 AND e.book_id=ANY($2::uuid[]) AND NOT b.active`, spaceID, ids); err != nil {
		return 0, err
	}
	tag, err := tx.Exec(ctx, `DELETE FROM shelf.books
		WHERE space_id=$1 AND id=ANY($2::uuid[]) AND NOT active`, spaceID, ids)
	if err != nil {
		return 0, err
	}
	if len(coverIDs) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE shelf.covers c
			SET retiring_at = coalesce(c.retiring_at, now())
			WHERE c.space_id=$1 AND c.id=ANY($2::uuid[])
			  AND NOT EXISTS (SELECT 1 FROM shelf.books b WHERE b.space_id=c.space_id AND b.cover_id=c.id)`,
			spaceID, db.UUIDArray(coverIDs)); err != nil {
			return 0, err
		}
	}
	return tag.RowsAffected(), nil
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
