package books

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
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
	EndPage   nullable[int]    `json:"end_page"`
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
	retain := make(map[uuid.UUID]bool)
	survivors := make([]uuid.UUID, 0, len(input.Chapters))
	for i, chapter := range input.Chapters {
		if !httpx.ValidText(chapter.Title, 500) {
			httpx.WriteError(w, req, httpx.Invalid("chapters"))
			return
		}
		titles[i] = strings.TrimSpace(chapter.Title)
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
		existingByID := make(map[uuid.UUID]Chapter, len(existing.Chapters))
		omitted := make([]uuid.UUID, 0, len(existing.Chapters))
		maxPosition, retained := -1, 0
		for _, chapter := range existing.Chapters {
			existingByID[chapter.ID] = chapter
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
		startPages := make([]*int, len(input.Chapters))
		endPages := make([]*int, len(input.Chapters))
		for i, chapter := range input.Chapters {
			var sp, ep *int
			if chapter.ID.present {
				prev := existingByID[ids[i]]
				sp = prev.StartPage
				ep = prev.EndPage
			}
			if chapter.StartPage.present {
				sp = chapter.StartPage.value
			}
			if chapter.EndPage.present {
				ep = chapter.EndPage.value
			}
			if !validateChapterPages(sp, ep, existing.Pages) {
				return httpx.Invalid("chapters")
			}
			startPages[i] = sp
			endPages[i] = ep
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
		if len(existing.Chapters) == 0 && len(ids) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
				SET current_page = NULL, version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND edition_id = $3
					AND page_chapter_id IS NULL AND current_page IS NOT NULL`,
				spaceID, bookID, editionID); err != nil {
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
			_, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (id, edition_id, title, position, start_page, end_page)
				SELECT id,$1,title,position-1,start_page,end_page
				FROM unnest($2::uuid[],$3::text[],$4::integer[],$5::integer[]) WITH ORDINALITY AS val(id,title,start_page,end_page,position)
				ON CONFLICT (edition_id,id) DO UPDATE
				SET title=EXCLUDED.title, position=EXCLUDED.position,
					start_page=EXCLUDED.start_page, end_page=EXCLUDED.end_page`,
				editionID, db.UUIDArray(ids), titles, startPages, endPages)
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

func chapterPath(req *http.Request) (spaceID, bookID, editionID, chapterID uuid.UUID, err error) {
	spaceID, bookID, editionID, err = editionPath(req)
	if err == nil {
		chapterID, err = httpx.PathUUID(req, "chapterId")
	}
	return
}

func chapterPositionsContiguous(chapters []Chapter) bool {
	for i, ch := range chapters {
		if ch.Position != i {
			return false
		}
	}
	return true
}

func maxChapterPosition(chapters []Chapter) int {
	maxPos := -1
	for _, ch := range chapters {
		maxPos = max(maxPos, ch.Position)
	}
	return maxPos
}

func reindexChapters(ctx context.Context, tx pgx.Tx, editionID uuid.UUID, ids []uuid.UUID, maxPos int) error {
	if len(ids) == 0 {
		return nil
	}
	offset := max(len(ids), maxPos+1)
	if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$3
		WHERE edition_id=$1 AND id=ANY($2::uuid[])`, editionID, db.UUIDArray(ids), offset); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE shelf.chapters c SET position=val.position-1
		FROM unnest($2::uuid[]) WITH ORDINALITY AS val(id,position)
		WHERE c.edition_id=$1 AND c.id=val.id`, editionID, db.UUIDArray(ids))
	return err
}

func findChapterIndex(chapters []Chapter, id uuid.UUID) int {
	for i, ch := range chapters {
		if ch.ID == id {
			return i
		}
	}
	return -1
}

func (r routes) createChapter(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, err := editionPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version   string        `json:"version"`
		Title     string        `json:"title"`
		Position  nullable[int] `json:"position"`
		StartPage nullable[int] `json:"start_page"`
		EndPage   nullable[int] `json:"end_page"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok {
		invalid = append(invalid, "version")
	}
	if !httpx.ValidText(input.Title, 500) {
		invalid = append(invalid, "title")
	}
	if input.Position.present && input.Position.value != nil && (*input.Position.value < 0 || *input.Position.value > 999) {
		invalid = append(invalid, "position")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	title := strings.TrimSpace(input.Title)
	newID := uuid.New()
	var edition Edition
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		if _, _, err := lockEdition(ctx, tx, spaceID, bookID, editionID, version); err != nil {
			return err
		}
		existing, err := loadEdition(ctx, tx, spaceID, bookID, editionID)
		if err != nil {
			return err
		}
		if len(existing.Chapters) >= 1000 {
			return httpx.Invalid("chapters")
		}
		if !validateChapterPages(input.StartPage.value, input.EndPage.value, existing.Pages) {
			return httpx.Invalid("start_page", "end_page")
		}
		targetPos := len(existing.Chapters)
		if input.Position.present && input.Position.value != nil {
			targetPos = *input.Position.value
		}
		if targetPos < 0 || targetPos > len(existing.Chapters) {
			return httpx.Invalid("position")
		}
		if len(existing.Chapters) == 0 {
			if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
				SET current_page = NULL, version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND edition_id = $3
					AND page_chapter_id IS NULL AND current_page IS NOT NULL`,
				spaceID, bookID, editionID); err != nil {
				return err
			}
		}
		maxPos := maxChapterPosition(existing.Chapters)
		if chapterPositionsContiguous(existing.Chapters) {
			if targetPos < len(existing.Chapters) {
				offset := maxPos + 2
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$3
					WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2`,
					editionID, targetPos, offset); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (id, edition_id, title, position, start_page, end_page)
					VALUES ($1,$2,$3,$4,$5,$6)`,
					newID, editionID, title, targetPos, input.StartPage.value, input.EndPage.value); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position-$3
					WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2`,
					editionID, targetPos+offset, offset-1); err != nil {
					return err
				}
			} else {
				if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (id, edition_id, title, position, start_page, end_page)
					VALUES ($1,$2,$3,$4,$5,$6)`,
					newID, editionID, title, targetPos, input.StartPage.value, input.EndPage.value); err != nil {
					return err
				}
			}
		} else {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapters (id, edition_id, title, position, start_page, end_page)
				VALUES ($1,$2,$3,$4,$5,$6)`,
				newID, editionID, title, maxPos+1, input.StartPage.value, input.EndPage.value); err != nil {
				return err
			}
			ordered := make([]uuid.UUID, len(existing.Chapters))
			for i, ch := range existing.Chapters {
				ordered[i] = ch.ID
			}
			ordered = slices.Insert(ordered, targetPos, newID)
			if err := reindexChapters(ctx, tx, editionID, ordered, maxPos+1); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.editions SET version=version+1 WHERE id=$1", editionID); err != nil {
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
	httpx.JSON(w, http.StatusCreated, edition)
}

func (r routes) updateChapter(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, chapterID, err := chapterPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Version   string           `json:"version"`
		Title     nullable[string] `json:"title"`
		Position  nullable[int]    `json:"position"`
		StartPage nullable[int]    `json:"start_page"`
		EndPage   nullable[int]    `json:"end_page"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	version, ok := httpx.ParseVersion(input.Version, false)
	if !ok {
		invalid = append(invalid, "version")
	}
	hasField := input.Title.present || input.Position.present || input.StartPage.present || input.EndPage.present
	if !hasField {
		invalid = append(invalid, "title", "position", "start_page", "end_page")
	}
	if input.Title.present && (input.Title.value == nil || !httpx.ValidText(*input.Title.value, 500)) {
		invalid = append(invalid, "title")
	}
	if input.Position.present && (input.Position.value == nil || *input.Position.value < 0 || *input.Position.value > 999) {
		invalid = append(invalid, "position")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	sameInt := func(a, b *int) bool {
		return a == b || (a != nil && b != nil && *a == *b)
	}
	var edition Edition
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		if _, _, err := lockEdition(ctx, tx, spaceID, bookID, editionID, version); err != nil {
			return err
		}
		existing, err := loadEdition(ctx, tx, spaceID, bookID, editionID)
		if err != nil {
			return err
		}
		currentIdx := findChapterIndex(existing.Chapters, chapterID)
		if currentIdx < 0 {
			return pgx.ErrNoRows
		}
		current := existing.Chapters[currentIdx]
		title := current.Title
		sp := current.StartPage
		ep := current.EndPage
		targetIdx := currentIdx
		if input.Title.present {
			title = strings.TrimSpace(*input.Title.value)
		}
		if input.StartPage.present {
			sp = input.StartPage.value
		}
		if input.EndPage.present {
			ep = input.EndPage.value
		}
		if input.Position.present {
			targetIdx = *input.Position.value
			if targetIdx < 0 || targetIdx >= len(existing.Chapters) {
				return httpx.Invalid("position")
			}
		}
		if !validateChapterPages(sp, ep, existing.Pages) {
			return httpx.Invalid("start_page", "end_page")
		}
		changed := title != current.Title ||
			targetIdx != currentIdx ||
			!sameInt(sp, current.StartPage) ||
			!sameInt(ep, current.EndPage)
		if !changed {
			edition = existing
			return nil
		}
		if targetIdx == currentIdx {
			if _, err := tx.Exec(ctx, `UPDATE shelf.chapters
				SET title=$3, start_page=$4, end_page=$5
				WHERE edition_id=$1 AND id=$2 AND retired_at IS NULL`,
				editionID, chapterID, title, sp, ep); err != nil {
				return err
			}
		} else {
			maxPos := maxChapterPosition(existing.Chapters)
			if chapterPositionsContiguous(existing.Chapters) {
				tempPos := maxPos + 1
				offset := maxPos + 2
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=$3
					WHERE edition_id=$1 AND id=$2 AND retired_at IS NULL`,
					editionID, chapterID, tempPos); err != nil {
					return err
				}
				if targetIdx < currentIdx {
					if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$4
						WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2 AND position<$3`,
						editionID, targetIdx, currentIdx, offset); err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position-$3
						WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2`,
						editionID, targetIdx+offset, offset-1); err != nil {
						return err
					}
				} else {
					if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$4
						WHERE edition_id=$1 AND retired_at IS NULL AND position>$2 AND position<=$3`,
						editionID, currentIdx, targetIdx, offset); err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position-$3
						WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2`,
						editionID, currentIdx+1+offset, offset+1); err != nil {
						return err
					}
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters
					SET title=$3, position=$4, start_page=$5, end_page=$6
					WHERE edition_id=$1 AND id=$2 AND retired_at IS NULL`,
					editionID, chapterID, title, targetIdx, sp, ep); err != nil {
					return err
				}
			} else {
				ordered := make([]uuid.UUID, 0, len(existing.Chapters))
				for i, ch := range existing.Chapters {
					if i != currentIdx {
						ordered = append(ordered, ch.ID)
					}
				}
				ordered = slices.Insert(ordered, targetIdx, chapterID)
				if err := reindexChapters(ctx, tx, editionID, ordered, maxPos); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters
					SET title=$3, start_page=$4, end_page=$5
					WHERE edition_id=$1 AND id=$2 AND retired_at IS NULL`,
					editionID, chapterID, title, sp, ep); err != nil {
					return err
				}
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.editions SET version=version+1 WHERE id=$1", editionID); err != nil {
			return err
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
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, edition)
}

func deleteChapterParams(raw string) (version int64, confirmRemoval string, err error) {
	values, err := url.ParseQuery(raw)
	if err != nil {
		return 0, "", httpx.Malformed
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
	if confirmList, hasConfirm := values["confirm_removal"]; hasConfirm {
		if len(confirmList) != 1 || confirmList[0] == "" {
			invalid = append(invalid, "confirm_removal")
		} else {
			confirmRemoval = confirmList[0]
		}
	}
	if len(invalid) > 0 {
		return 0, "", httpx.Invalid(invalid...)
	}
	return version, confirmRemoval, nil
}

func (r routes) deleteChapter(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, editionID, chapterID, err := chapterPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, confirmRemoval, err := deleteChapterParams(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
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
		currentIdx := findChapterIndex(existing.Chapters, chapterID)
		if currentIdx < 0 {
			return pgx.ErrNoRows
		}
		if err := confirmChapterRemoval(ctx, tx, spaceID, bookID, editionID, version, []uuid.UUID{chapterID}, confirmRemoval); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.chapters SET retired_at=now() WHERE edition_id=$1 AND id=$2",
			editionID, chapterID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.tracking
			SET page_chapter_id = NULL, current_page = NULL, version = version + 1, updated_at = now()
			WHERE space_id = $1 AND book_id = $2 AND edition_id = $3 AND page_chapter_id = $4`,
			spaceID, bookID, editionID, chapterID); err != nil {
			return err
		}
		if currentIdx < len(existing.Chapters)-1 {
			maxPos := maxChapterPosition(existing.Chapters)
			if chapterPositionsContiguous(existing.Chapters) {
				offset := maxPos + 2
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position+$3
					WHERE edition_id=$1 AND retired_at IS NULL AND position>$2`,
					editionID, currentIdx, offset); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.chapters SET position=position-$3
					WHERE edition_id=$1 AND retired_at IS NULL AND position>=$2`,
					editionID, currentIdx+1+offset, offset+1); err != nil {
					return err
				}
			} else {
				ordered := make([]uuid.UUID, 0, len(existing.Chapters)-1)
				for i, ch := range existing.Chapters {
					if i != currentIdx {
						ordered = append(ordered, ch.ID)
					}
				}
				if err := reindexChapters(ctx, tx, editionID, ordered, maxPos); err != nil {
					return err
				}
			}
		}
		if _, err := tx.Exec(ctx, "UPDATE shelf.editions SET version=version+1 WHERE id=$1", editionID); err != nil {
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
