package books

import (
	"context"
	"errors"
	"net/http"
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

func (r routes) write(req *http.Request, spaceID uuid.UUID, mutate func(context.Context, pgx.Tx, policy.Member) error) error {
	run := func() error {
		return r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
			member, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req)
			if err != nil {
				return err
			}
			if err := mutate(ctx, tx, member); err != nil {
				return err
			}
			return db.BumpRevision(ctx, tx, spaceID)
		})
	}
	err := run()
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		switch pgErr.ConstraintName {
		case "live_work", "live_isbn", "live_edition", "live_name":
			// A writer outside the space-lock protocol may have won. Resolve it
			// with the same duplicate checks after rolling back the old snapshot.
			return run()
		}
	}
	return err
}

type bookState struct {
	version  int64
	slot     uuid.UUID
	metadata bookDraft
}

func lockBook(ctx context.Context, tx pgx.Tx, spaceID, bookID uuid.UUID, version int64, active bool) (bookState, error) {
	var b bookState
	draft := &b.metadata
	draft.Description.present, draft.OLWorkID.present, draft.CoverID.present = true, true, true
	draft.Tags.present, draft.SeriesName.present, draft.SeriesNumber.present = true, true, true
	err := tx.QueryRow(ctx, `SELECT version, distinct_slot, title, author, norm_title, norm_author, description, ol_work_id, cover_id::text, tags, series_name, series_number::double precision
		FROM shelf.books WHERE space_id=$1 AND id=$2 AND active=$3 FOR UPDATE`, spaceID, bookID, active).
		Scan(&b.version, &b.slot, &draft.Title, &draft.Author, &draft.normTitle, &draft.normAuthor,
			&draft.Description.value, &draft.OLWorkID.value, &draft.CoverID.value,
			&draft.Tags.value, &draft.SeriesName.value, &draft.SeriesNumber.value)
	if err == nil && b.version != version {
		err = httpx.Stale(b.version)
	}
	return b, err
}

func bookIdentity(ctx context.Context, tx pgx.Tx, spaceID, bookID uuid.UUID, draft bookDraft) (identity, error) {
	id := draft.identity()
	rows, err := tx.Query(ctx, "SELECT isbn13, ol_edition_id FROM shelf.editions WHERE space_id=$1 AND book_id=$2", spaceID, bookID)
	if err != nil {
		return id, err
	}
	defer rows.Close()
	for rows.Next() {
		var isbn, olID *string
		if err := rows.Scan(&isbn, &olID); err != nil {
			return id, err
		}
		id.addEdition(isbn, olID)
	}
	return id, rows.Err()
}

type metadataPatch struct {
	Title        nullable[string]   `json:"title"`
	Author       nullable[string]   `json:"author"`
	Description  nullable[string]   `json:"description"`
	OLWorkID     nullable[string]   `json:"ol_work_id"`
	CoverID      nullable[string]   `json:"cover_id"`
	Tags         nullable[[]string] `json:"tags"`
	SeriesName   nullable[string]   `json:"series_name"`
	SeriesNumber nullable[float64]  `json:"series_number"`
}

func (p metadataPatch) valid() bool {
	return (p.Title.present || p.Author.present || p.Description.present || p.OLWorkID.present || p.CoverID.present ||
		p.Tags.present || p.SeriesName.present || p.SeriesNumber.present) &&
		(!p.Title.present || p.Title.value != nil) && (!p.Author.present || p.Author.value != nil) &&
		(!p.Tags.present || p.Tags.value != nil)
}

func (p metadataPatch) apply(draft *bookDraft) {
	if p.Title.present {
		draft.Title = *p.Title.value
	}
	if p.Author.present {
		draft.Author = *p.Author.value
	}
	if p.Description.present {
		draft.Description = p.Description
	}
	if p.OLWorkID.present {
		draft.OLWorkID = p.OLWorkID
	}
	if p.CoverID.present {
		draft.CoverID = p.CoverID
	}
	if p.Tags.present {
		draft.Tags = p.Tags
	}
	if p.SeriesName.present {
		draft.SeriesName = p.SeriesName
	}
	if p.SeriesNumber.present {
		draft.SeriesNumber = p.SeriesNumber
	}
}

func (r routes) update(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := progress.BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version  string        `json:"version"`
		Fields   metadataPatch `json:"fields"`
		Decision *decision     `json:"decision"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok || !input.Fields.valid() {
		httpx.WriteError(w, req, httpx.Invalid("version", "fields"))
		return
	}
	var book Book
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, member policy.Member) error {
		current, err := lockBook(ctx, tx, spaceID, bookID, version, true)
		if err != nil {
			return err
		}
		draft := current.metadata
		input.Fields.apply(&draft)
		draft.Decision = input.Decision
		if err := draft.validateMetadata(); err != nil {
			return err
		}
		if input.Fields.CoverID.present {
			if err := validateCover(ctx, tx, spaceID, draft.coverID); err != nil {
				return err
			}
		}
		slot := current.slot
		pairChanged := draft.normTitle != current.metadata.normTitle || draft.normAuthor != current.metadata.normAuthor
		workChanged := !sameID(draft.OLWorkID.value, current.metadata.OLWorkID.value)
		if pairChanged || workChanged {
			id, err := bookIdentity(ctx, tx, spaceID, bookID, draft)
			if err != nil {
				return err
			}
			id.TargetVersion = version
			// An unchanged name keeps its existing slot and confirmation.
			if !pairChanged {
				id.Title, id.Author = "", ""
			}
			distinct, err := checkMatches(ctx, tx, spaceID, member, id, bookID, draft.Decision, false, false)
			if err != nil {
				return err
			}
			// Only check trash against identity values newly introduced by this edit;
			// unchanged ol_work_id, isbn13, and ol_edition_id must not trigger spurious deleted_match.
			if !distinct {
				if trashID, checkTrash := updateTrashIdentity(id, pairChanged, workChanged); checkTrash {
					if err := checkTrashMatches(ctx, tx, spaceID, member, trashID, bookID, draft.Decision); err != nil {
						return err
					}
				}
			}
			if pairChanged {
				slot = uuid.Nil
				if distinct {
					slot = bookID
				}
			}
		}
		tags := []string{}
		if draft.Tags.value != nil {
			tags = *draft.Tags.value
		}
		_, err = tx.Exec(ctx, `UPDATE shelf.books SET title=$3, author=$4, norm_title=$5, norm_author=$6,
			description=$7, ol_work_id=$8, cover_id=$9, distinct_slot=$10, tags=$11, series_name=$12, series_number=$13, version=version+1 WHERE space_id=$1 AND id=$2`,
			spaceID, bookID, strings.TrimSpace(draft.Title), strings.TrimSpace(draft.Author), draft.normTitle, draft.normAuthor,
			draft.Description.value, draft.OLWorkID.value, draft.coverID, slot, tags, normalizeOptionalText(draft.SeriesName.value), draft.SeriesNumber.value)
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

func updateTrashIdentity(id identity, pairChanged, workChanged bool) (identity, bool) {
	trash := identity{TargetVersion: id.TargetVersion}
	if pairChanged {
		trash.Title, trash.Author = id.Title, id.Author
	}
	if workChanged && id.Work != nil {
		trash.Work = id.Work
	}
	return trash, pairChanged || trash.Work != nil
}

func sameID(a, b *string) bool {
	return a == b || a != nil && b != nil && *a == *b
}
