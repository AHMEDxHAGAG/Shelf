package books

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type chapterReplacement struct {
	ID        nullable[string] `json:"id"`
	Title     string           `json:"title"`
	StartPage nullable[int]    `json:"start_page"`
}

type chapterCheck struct {
	Chapter uuid.UUID
	User    string
	At      time.Time
}

func (r routes) replaceChapters(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, err := editionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version   string               `json:"version"`
		TOCSource string               `json:"toc_source"`
		Chapters  []chapterReplacement `json:"chapters"`
		Confirm   string               `json:"confirm_removal"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok || !validTOCSource(input.TOCSource) || input.Chapters == nil || len(input.Chapters) > 1000 {
		httpx.WriteError(w, req, httpx.Invalid("version", "toc_source", "chapters"))
		return
	}
	ids := make([]uuid.UUID, len(input.Chapters))
	titles := make([]string, len(input.Chapters))
	startPages := make([]*int, len(input.Chapters))
	hasStartPage := make([]bool, len(input.Chapters))
	retain := make(map[uuid.UUID]bool)
	survivors := make([]uuid.UUID, 0, len(input.Chapters))
	for i, chapter := range input.Chapters {
		if !httpx.ValidText(chapter.Title, 500) {
			httpx.WriteError(w, req, httpx.Invalid("chapters"))
			return
		}
		if chapter.StartPage.value != nil && (*chapter.StartPage.value < 1 || *chapter.StartPage.value > 100000) {
			httpx.WriteError(w, req, httpx.Invalid("chapters"))
			return
		}
		titles[i] = strings.TrimSpace(chapter.Title)
		startPages[i] = chapter.StartPage.value
		hasStartPage[i] = chapter.StartPage.present
		if !chapter.ID.present {
			ids[i] = uuid.New()
			continue
		}
		if chapter.ID.value == nil {
			httpx.WriteError(w, req, httpx.Invalid("chapters"))
			return
		}
		id, ok := httpx.ParseUUID(*chapter.ID.value)
		if !ok || retain[id] {
			httpx.WriteError(w, req, httpx.Invalid("chapters"))
			return
		}
		ids[i], retain[id] = id, true
		survivors = append(survivors, id)
	}
	var edition Edition
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		if _, _, err := lockEdition(ctx, tx, spaceID, bookID, editionID, version); err != nil {
			return err
		}
		existing, err := loadEdition(ctx, tx, spaceID, bookID, editionID)
		if err != nil {
			return err
		}
		existingStartPages := make(map[uuid.UUID]*int, len(existing.Chapters))
		omitted := make([]uuid.UUID, 0, len(existing.Chapters))
		maxPosition, retained := -1, 0
		for _, chapter := range existing.Chapters {
			existingStartPages[chapter.ID] = chapter.StartPage
			maxPosition = max(maxPosition, chapter.Position)
			if retain[chapter.ID] {
				retained++
			} else {
				omitted = append(omitted, chapter.ID)
			}
		}
		if retained != len(survivors) {
			return httpx.Invalid("chapters")
		}
		for i, id := range ids {
			if !hasStartPage[i] {
				if prev, ok := existingStartPages[id]; ok {
					startPages[i] = prev
				}
			}
		}
		if len(omitted) > 0 {
			if err := confirmChapterRemoval(ctx, tx, spaceID, bookID, editionID, version, omitted, input.Confirm); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "UPDATE shelf.chapters SET retired_at=now() WHERE edition_id=$1 AND id=ANY($2::uuid[])",
				editionID, db.UUIDArray(omitted)); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
				SET page_chapter_id = NULL, current_page = NULL, version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND edition_id = $3 AND page_chapter_id = ANY($4::uuid[])`,
				spaceID, bookID, editionID, db.UUIDArray(omitted)); err != nil {
				return err
			}
		}
		if len(survivors) > 0 {
			offset := max(len(ids), maxPosition+1)
			if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$3
				WHERE edition_id=$1 AND id=ANY($2::uuid[])`, editionID, db.UUIDArray(survivors), offset); err != nil {
				return err
			}
		}
		if len(ids) > 0 {
			_, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (id, edition_id, title, position, start_page)
				SELECT id,$1,title,position-1,start_page FROM unnest($2::uuid[],$3::text[],$4::integer[]) WITH ORDINALITY AS val(id,title,start_page,position)
				ON CONFLICT (edition_id,id) DO UPDATE SET title=EXCLUDED.title, position=EXCLUDED.position, start_page=EXCLUDED.start_page`,
				editionID, db.UUIDArray(ids), titles, startPages)
			if err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.editions SET toc_source=$2, version=version+1 WHERE id=$1", editionID, input.TOCSource); err != nil {
			return err
		}
		if err := bumpBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		edition, err = loadEdition(ctx, tx, spaceID, bookID, editionID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, edition)
}

func confirmChapterRemoval(ctx context.Context, tx pgx.Tx, spaceID, bookID, editionID uuid.UUID,
	version int64, omitted []uuid.UUID, confirmation string) error {
	rows, err := tx.Query(ctx, `SELECT chapter_id, user_id, checked_at FROM shelf.chapter_checks
		WHERE space_id=$1 AND book_id=$2 AND edition_id=$3 AND chapter_id=ANY($4::uuid[])
		ORDER BY chapter_id, user_id`, spaceID, bookID, editionID, db.UUIDArray(omitted))
	if err != nil {
		return err
	}
	affected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (chapterCheck, error) {
		var check chapterCheck
		err := row.Scan(&check.Chapter, &check.User, &check.At)
		check.At = check.At.UTC()
		return check, err
	})
	if err != nil || len(affected) == 0 {
		return err
	}
	hash := digest("chapter-removal", spaceID, bookID, editionID, version, omitted, affected)
	if confirmation != hash {
		return confirmationRequired(len(affected), hash)
	}
	return nil
}
