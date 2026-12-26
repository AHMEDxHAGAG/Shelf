package books

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/progress"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func checkEditionIDs(ctx context.Context, tx pgx.Tx, spaceID, excludedEdition uuid.UUID, member policy.Member, work, isbn, olID *string) error {
	id := identity{excludedEdition: excludedEdition}
	id.addEdition(isbn, olID)
	hits, err := matchingBooks(ctx, tx, spaceID, uuid.Nil, id, true)
	if err != nil || len(hits) == 0 {
		return err
	}
	return strongConflict(ctx, tx, spaceID, member, work, hits, false)
}

func bumpBook(ctx context.Context, tx pgx.Tx, spaceID, bookID uuid.UUID) error {
	_, err := tx.Exec(ctx, "UPDATE shelf.books SET version=version+1 WHERE space_id=$1 AND id=$2", spaceID, bookID)
	return err
}

func (r routes) createEdition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var draft editionDraft
	if err := httpx.DecodeJSON(w, req, &draft); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if err := draft.validate(""); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	id := uuid.New()
	var edition Edition
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, member policy.Member) error {
		var work *string
		if err := tx.QueryRow(ctx, `SELECT ol_work_id FROM shelf.books WHERE space_id=$1 AND id=$2 AND active FOR UPDATE`,
			spaceID, bookID).Scan(&work); err != nil {
			return err
		}
		if err := checkEditionIDs(ctx, tx, spaceID, uuid.Nil, member, work, draft.ISBN.value, draft.OLEditionID.value); err != nil {
			return err
		}
		if err := insertEdition(ctx, tx, spaceID, bookID, id, draft); err != nil {
			return err
		}
		if err := bumpBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		edition, err = loadEdition(ctx, tx, spaceID, bookID, id)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, edition)
}

func editionPath(req *http.Request) (spaceID, bookID, editionID uuid.UUID, err error) {
	spaceID, bookID, err = progress.BookPath(req)
	if err == nil {
		editionID, err = httpx.PathUUID(req, "editionId")
	}
	return
}

func lockEdition(ctx context.Context, tx pgx.Tx, spaceID, bookID, editionID uuid.UUID, version int64) (editionDraft, *string, error) {
	var draft editionDraft
	var work *string
	var current int64
	err := tx.QueryRow(ctx, `SELECT e.version, e.label, e.pages, e.isbn13, e.ol_edition_id, b.ol_work_id
		FROM shelf.editions e JOIN shelf.books b ON (b.space_id,b.id)=(e.space_id,e.book_id)
		WHERE e.space_id=$1 AND e.book_id=$2 AND e.id=$3 AND e.book_active FOR UPDATE OF e,b`,
		spaceID, bookID, editionID).Scan(&current, &draft.Label, &draft.Pages.value, &draft.ISBN.value, &draft.OLEditionID.value, &work)
	if err == nil && version != current {
		err = httpx.Stale(current)
	}
	return draft, work, err
}

func (r routes) updateEdition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, err := editionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version   string           `json:"version"`
		Label     nullable[string] `json:"label"`
		ISBN      nullable[string] `json:"isbn13"`
		OLEdition nullable[string] `json:"ol_edition_id"`
		Pages     nullable[int]    `json:"pages"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalidFields []string
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok {
		invalidFields = append(invalidFields, "version")
	}
	hasField := input.Label.present || input.Pages.present || input.ISBN.present || input.OLEdition.present
	if !hasField {
		invalidFields = append(invalidFields, "label", "isbn13", "ol_edition_id", "pages")
	}
	if input.Label.present && (input.Label.value == nil || !httpx.ValidText(*input.Label.value, 200)) {
		invalidFields = append(invalidFields, "label")
	}
	if !canonicalISBN(input.ISBN.value) {
		invalidFields = append(invalidFields, "isbn13")
	}
	if !canonicalOL(input.OLEdition.value, "/books/", editionPattern) {
		invalidFields = append(invalidFields, "ol_edition_id")
	}
	if input.Pages.value != nil && (*input.Pages.value < 1 || *input.Pages.value > 100000) {
		invalidFields = append(invalidFields, "pages")
	}
	if len(invalidFields) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalidFields...))
		return
	}
	sameInt := func(a, b *int) bool {
		return a == b || (a != nil && b != nil && *a == *b)
	}
	var edition Edition
	run := func() error {
		return r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
			member, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req)
			if err != nil {
				return err
			}
			prev, work, err := lockEdition(ctx, tx, spaceID, bookID, editionID, version)
			if err != nil {
				return err
			}
			draft := prev
			if input.Label.present {
				draft.Label = strings.TrimSpace(*input.Label.value)
			}
			if input.Pages.present {
				draft.Pages = input.Pages
			}
			if input.ISBN.present {
				draft.ISBN = input.ISBN
			}
			if input.OLEdition.present {
				draft.OLEditionID = input.OLEdition
			}
			changed := draft.Label != prev.Label ||
				!sameInt(draft.Pages.value, prev.Pages.value) ||
				!sameID(draft.ISBN.value, prev.ISBN.value) ||
				!sameID(draft.OLEditionID.value, prev.OLEditionID.value)
			if !changed {
				edition, err = loadEdition(ctx, tx, spaceID, bookID, editionID)
				return err
			}
			if err := checkEditionIDs(ctx, tx, spaceID, editionID, member, work, draft.ISBN.value, draft.OLEditionID.value); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE shelf.editions SET label=$2, pages=$3, isbn13=$4, ol_edition_id=$5, version=version+1
				WHERE id=$1`, editionID, draft.Label, draft.Pages.value, draft.ISBN.value, draft.OLEditionID.value)
			if err != nil {
				return err
			}
			if draft.Pages.value != nil && (prev.Pages.value == nil || *draft.Pages.value < *prev.Pages.value) {
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET start_page = NULL, end_page = NULL
					WHERE edition_id = $1 AND retired_at IS NULL AND (start_page > $2 OR end_page > $2)`,
					editionID, *draft.Pages.value); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
					SET page_chapter_id = NULL, current_page = NULL, version = version + 1, updated_at = now()
					WHERE space_id = $1 AND book_id = $2 AND edition_id = $3 AND current_page > $4`,
					spaceID, bookID, editionID, *draft.Pages.value); err != nil {
					return err
				}
			}
			if err := bumpBook(ctx, tx, spaceID, bookID); err != nil {
				return err
			}
			if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
				return err
			}
			edition, err = loadEdition(ctx, tx, spaceID, bookID, editionID)
			return err
		})
	}
	err = run()
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		switch pgErr.ConstraintName {
		case "live_work", "live_isbn", "live_edition", "live_name":
			err = run()
		}
	}
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, edition)
}

func deleteEditionParams(raw string) (version int64, targetEdition *uuid.UUID, err error) {
	values, err := url.ParseQuery(raw)
	if err != nil {
		return 0, nil, httpx.Malformed
	}
	var invalid []string
	verList := values["version"]
	if len(verList) != 1 {
		invalid = append(invalid, "version")
	} else {
		var ok bool
		version, ok = httpx.ParseVersion(verList[0], false)
		if !ok {
			invalid = append(invalid, "version")
		}
	}
	if targetList, hasTarget := values["target_edition_id"]; hasTarget {
		if len(targetList) != 1 {
			invalid = append(invalid, "target_edition_id")
		} else if id, ok := httpx.ParseUUID(targetList[0]); !ok {
			invalid = append(invalid, "target_edition_id")
		} else {
			targetEdition = &id
		}
	}
	if len(invalid) > 0 {
		return 0, nil, httpx.Invalid(invalid...)
	}
	return version, targetEdition, nil
}

func (r routes) deleteEdition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, err := editionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, targetEdition, err := deleteEditionParams(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if targetEdition != nil && *targetEdition == editionID {
		httpx.WriteError(w, req, httpx.Invalid("target_edition_id"))
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		if _, _, err := lockEdition(ctx, tx, spaceID, bookID, editionID, version); err != nil {
			return err
		}
		var editionCount int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.editions WHERE space_id=$1 AND book_id=$2`,
			spaceID, bookID).Scan(&editionCount); err != nil {
			return err
		}
		if editionCount <= 1 {
			return &httpx.Error{Status: 409, Code: "last_edition", Message: "A book must have at least one edition."}
		}
		if targetEdition != nil {
			var exists int
			err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.editions
				WHERE space_id=$1 AND book_id=$2 AND id=$3 AND id<>$4 AND book_active FOR UPDATE`,
				spaceID, bookID, *targetEdition, editionID).Scan(&exists)
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.Invalid("target_edition_id")
			}
			if err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, `SELECT user_id, version::text FROM shelf.tracking
			WHERE space_id=$1 AND book_id=$2 AND edition_id=$3 ORDER BY user_id`,
			spaceID, bookID, editionID)
		if err != nil {
			return err
		}
		affected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) ([2]string, error) {
			var entry [2]string
			err := row.Scan(&entry[0], &entry[1])
			return entry, err
		})
		if err != nil {
			return err
		}
		if len(affected) > 0 {
			if targetEdition == nil {
				hash := digest("delete-edition", spaceID, bookID, editionID, version, affected)
				return &httpx.Error{
					Status:  409,
					Code:    "confirmation_required",
					Message: "Readers are tracking this edition. Specify target_edition_id to migrate them before deleting.",
					Details: struct {
						AffectedCount int    `json:"affected_count"`
						Digest        string `json:"digest"`
					}{len(affected), hash},
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
				SET edition_id=$4, page_chapter_id=NULL, current_page=NULL, version=version+1, updated_at=now()
				WHERE space_id=$1 AND book_id=$2 AND edition_id=$3`,
				spaceID, bookID, editionID, *targetEdition); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
			WHERE space_id=$1 AND book_id=$2 AND edition_id=$3`, spaceID, bookID, editionID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.reading_notes SET edition_id = NULL, chapter_id = NULL
			WHERE space_id=$1 AND book_id=$2 AND edition_id=$3`, spaceID, bookID, editionID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapters WHERE edition_id=$1`, editionID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.editions
			WHERE space_id=$1 AND book_id=$2 AND id=$3`, spaceID, bookID, editionID); err != nil {
			return err
		}
		return bumpBook(ctx, tx, spaceID, bookID)
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
