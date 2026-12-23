package books

import (
	"context"
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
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
		book, err = loadBook(ctx, tx, spaceID, bookID, true)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, book)
}
