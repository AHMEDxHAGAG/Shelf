package progress

import (
	"context"
	"errors"
	"net/http"

	"github.com/AHMEDxHAGAG/Shelf/internal/activity"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type ReadingStatus string

const (
	StatusWantToRead ReadingStatus = "want_to_read"
	StatusReading    ReadingStatus = "reading"
	StatusPaused     ReadingStatus = "paused"
	StatusFinished   ReadingStatus = "finished"
	StatusDNF        ReadingStatus = "dnf"
)

func ValidStatus(s ReadingStatus) bool {
	switch s {
	case StatusWantToRead, StatusReading, StatusPaused, StatusFinished, StatusDNF:
		return true
	default:
		return false
	}
}

type Reader struct {
	UserID                 string        `json:"user_id"`
	EditionID              uuid.UUID     `json:"edition_id"`
	Status                 ReadingStatus `json:"status,omitempty"`
	Done                   int           `json:"done"`
	Total                  int           `json:"total"`
	Percent                *int          `json:"percent"`
	CurrentChapterID       *uuid.UUID    `json:"current_chapter_id,omitempty"`
	CurrentChapterTitle    *string       `json:"current_chapter_title,omitempty"`
	CurrentChapterPosition *int          `json:"current_chapter_position,omitempty"`
	CurrentPage            *int          `json:"current_page,omitempty"`
}

type Mine struct {
	Reader
	Version string      `json:"version"`
	Checked []uuid.UUID `json:"checked_chapter_ids"`
}

type Progress struct {
	Readers []Reader `json:"readers"`
	Mine    *Mine    `json:"mine"`
}

func percent(done, total int) *int {
	if total == 0 {
		return nil
	}
	value := 100 * done / total
	return &value
}

func readerPercent(status ReadingStatus, done, total int, currentPage, editionPages, curStartPage, curEndPage *int) *int {
	if total == 0 {
		if editionPages != nil && *editionPages > 0 {
			if status == StatusFinished {
				value := 100
				return &value
			}
			if currentPage != nil && *currentPage > 0 {
				value := min(100, 100*(*currentPage)/(*editionPages))
				return &value
			}
		}
		return nil
	}
	base := 100 * done / total
	if status != StatusFinished && currentPage != nil && curStartPage != nil && curEndPage != nil &&
		*curEndPage >= *curStartPage && *currentPage >= *curStartPage && *currentPage <= *curEndPage {
		span := *curEndPage - *curStartPage + 1
		intra := (100 * (*currentPage - *curStartPage)) / (span * total)
		value := min(99, base+intra)
		return &value
	}
	return &base
}

func ListReaders(ctx context.Context, q db.Queryer, spaceID uuid.UUID, bookID *uuid.UUID) (map[uuid.UUID][]Reader, error) {
	var ids []uuid.UUID
	if bookID != nil {
		ids = []uuid.UUID{*bookID}
	}
	return ListReadersForBooks(ctx, q, spaceID, ids)
}

func ListReadersForBooks(ctx context.Context, q db.Queryer, spaceID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID][]Reader, error) {
	rows, err := q.Query(ctx, `
		WITH active_tracking AS (
			SELECT t.space_id, t.book_id, t.user_id, t.edition_id, t.status, t.page_chapter_id, t.current_page
			FROM shelf.tracking t
			JOIN shelf.members m USING (space_id, user_id)
			JOIN shelf.books b ON (b.space_id, b.id) = (t.space_id, t.book_id)
			WHERE t.space_id = $1 AND ($2::uuid[] IS NULL OR t.book_id = ANY($2))
				AND b.active AND m.left_at IS NULL
		), totals AS (
			SELECT c.edition_id, count(*) AS total
			FROM (SELECT DISTINCT edition_id FROM active_tracking) e
			JOIN shelf.chapters c USING (edition_id)
			WHERE c.retired_at IS NULL GROUP BY c.edition_id
		), checked AS (
			SELECT t.book_id, t.user_id, count(*) AS done
			FROM active_tracking t
			JOIN shelf.chapter_checks k USING (space_id, book_id, user_id, edition_id)
			JOIN shelf.chapters c ON (c.edition_id, c.id) = (k.edition_id, k.chapter_id)
			WHERE c.retired_at IS NULL GROUP BY t.book_id, t.user_id
		)
		SELECT t.book_id, t.user_id, t.edition_id, t.status, coalesce(k.done, 0), coalesce(c.total, 0),
			cur.id, cur.title, cur.position,
			CASE
				WHEN coalesce(c.total, 0) = 0 AND t.page_chapter_id IS NULL THEN t.current_page
				WHEN t.page_chapter_id = cur.id THEN t.current_page
			END,
			e.pages, cur.start_page, cur.end_page
		FROM active_tracking t
		JOIN shelf.editions e ON e.id = t.edition_id
		LEFT JOIN totals c ON c.edition_id = t.edition_id
		LEFT JOIN checked k ON (k.book_id, k.user_id) = (t.book_id, t.user_id)
		LEFT JOIN LATERAL (
			SELECT ch.id, ch.title, ch.position, ch.start_page, ch.end_page
			FROM shelf.chapters ch
			WHERE ch.edition_id = t.edition_id
				AND ch.retired_at IS NULL
				AND NOT EXISTS (
					SELECT 1 FROM shelf.chapter_checks ck
					WHERE ck.space_id = t.space_id
						AND ck.user_id = t.user_id
						AND ck.book_id = t.book_id
						AND ck.edition_id = t.edition_id
						AND ck.chapter_id = ch.id
				)
			ORDER BY ch.position ASC
			LIMIT 1
		) cur ON true
		ORDER BY t.book_id, t.user_id`, spaceID, db.UUIDArray(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	readers := make(map[uuid.UUID][]Reader)
	for rows.Next() {
		var id uuid.UUID
		var reader Reader
		var editionPages, curStartPage, curEndPage *int
		if err := rows.Scan(
			&id,
			&reader.UserID,
			&reader.EditionID,
			&reader.Status,
			&reader.Done,
			&reader.Total,
			&reader.CurrentChapterID,
			&reader.CurrentChapterTitle,
			&reader.CurrentChapterPosition,
			&reader.CurrentPage,
			&editionPages,
			&curStartPage,
			&curEndPage,
		); err != nil {
			return nil, err
		}
		reader.Percent = readerPercent(reader.Status, reader.Done, reader.Total, reader.CurrentPage, editionPages, curStartPage, curEndPage)
		readers[id] = append(readers[id], reader)
	}
	return readers, rows.Err()
}

func getMine(ctx context.Context, q db.Queryer, spaceID, bookID uuid.UUID, sub string) (*Mine, error) {
	mine := Mine{Reader: Reader{UserID: sub}}
	var editionPages, curStartPage, curEndPage *int
	err := q.QueryRow(ctx, `
		SELECT t.edition_id, t.status, t.version::text,
			coalesce(tot.total, 0),
			ARRAY(
				SELECT c.id FROM shelf.chapter_checks k
				JOIN shelf.chapters c ON (c.edition_id, c.id) = (k.edition_id, k.chapter_id)
				WHERE (k.space_id, k.user_id, k.book_id, k.edition_id) = (t.space_id, t.user_id, t.book_id, t.edition_id)
					AND c.retired_at IS NULL
				ORDER BY c.position
			),
			cur.id, cur.title, cur.position,
			CASE
				WHEN coalesce(tot.total, 0) = 0 AND t.page_chapter_id IS NULL THEN t.current_page
				WHEN t.page_chapter_id = cur.id THEN t.current_page
			END,
			e.pages, cur.start_page, cur.end_page
		FROM shelf.tracking t
		JOIN shelf.editions e ON e.id = t.edition_id
		LEFT JOIN LATERAL (
			SELECT count(*)::int AS total FROM shelf.chapters c
			WHERE c.edition_id = t.edition_id AND c.retired_at IS NULL
		) tot ON true
		LEFT JOIN LATERAL (
			SELECT ch.id, ch.title, ch.position, ch.start_page, ch.end_page
			FROM shelf.chapters ch
			WHERE ch.edition_id = t.edition_id
				AND ch.retired_at IS NULL
				AND NOT EXISTS (
					SELECT 1 FROM shelf.chapter_checks ck
					WHERE ck.space_id = t.space_id
						AND ck.user_id = t.user_id
						AND ck.book_id = t.book_id
						AND ck.edition_id = t.edition_id
						AND ck.chapter_id = ch.id
				)
			ORDER BY ch.position ASC
			LIMIT 1
		) cur ON true
		WHERE t.space_id = $1 AND t.book_id = $2 AND t.user_id = $3`,
		spaceID, bookID, sub).Scan(
		&mine.EditionID,
		&mine.Status,
		&mine.Version,
		&mine.Total,
		&mine.Checked,
		&mine.CurrentChapterID,
		&mine.CurrentChapterTitle,
		&mine.CurrentChapterPosition,
		&mine.CurrentPage,
		&editionPages,
		&curStartPage,
		&curEndPage,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	mine.Done = len(mine.Checked)
	mine.Percent = readerPercent(mine.Status, mine.Done, mine.Total, mine.CurrentPage, editionPages, curStartPage, curEndPage)
	return &mine, nil
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}/progress", r.get)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/progress/me", r.selectEdition)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/progress/me", r.deleteMine)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/check", r.check)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/progress/position", r.setPosition)
}

func BookPath(r *http.Request) (uuid.UUID, uuid.UUID, error) {
	spaceID, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	bookID, err := httpx.PathUUID(r, "bookId")
	return spaceID, bookID, err
}

func (r routes) get(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var result Progress
	sub := auth.Subject(req.Context())
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		var exists int
		err := tx.QueryRow(ctx, "SELECT 1 FROM shelf.books WHERE space_id = $1 AND id = $2 AND active",
			spaceID, bookID).Scan(&exists)
		if err != nil {
			return err
		}
		readers, err := ListReaders(ctx, tx, spaceID, &bookID)
		if err != nil {
			return err
		}
		result.Readers = readers[bookID]
		if result.Readers == nil {
			result.Readers = []Reader{}
		}
		result.Mine, err = getMine(ctx, tx, spaceID, bookID, sub)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func staleVersion(resource string, current int64) *httpx.Error {
	err := httpx.Stale(current)
	switch resource {
	case "edition_version":
		err.Message = "The edition changed since it was read (edition_version)."
	case "tracking_version":
		err.Message = "Your reading progress changed since it was read (tracking_version)."
	}
	return err
}

func (r routes) selectEdition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Edition string  `json:"edition_id"`
		Version string  `json:"version"`
		Status  *string `json:"status"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	editionID, ok := httpx.ParseUUID(input.Edition)
	if !ok {
		invalid = append(invalid, "edition_id")
	}
	version, ok := httpx.ParseVersion(input.Version, true)
	if !ok {
		invalid = append(invalid, "version")
	}
	var requestedStatus *ReadingStatus
	if input.Status != nil {
		status := ReadingStatus(*input.Status)
		if !ValidStatus(status) {
			invalid = append(invalid, "status")
		} else {
			requestedStatus = &status
		}
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	r.write(w, req, spaceID, bookID, func(ctx context.Context, tx pgx.Tx, sub string) (bool, error) {
		var exists int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.editions
			WHERE space_id = $1 AND book_id = $2 AND id = $3 AND book_active FOR UPDATE`,
			spaceID, bookID, editionID).Scan(&exists); err != nil {
			return false, err
		}
		var currentEdition uuid.UUID
		var currentStatus ReadingStatus
		var currentVersion int64
		err := tx.QueryRow(ctx, `SELECT edition_id, status, version FROM shelf.tracking
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3 FOR UPDATE`, spaceID, bookID, sub).
			Scan(&currentEdition, &currentStatus, &currentVersion)
		if errors.Is(err, pgx.ErrNoRows) && version == 0 {
			status := StatusWantToRead
			if requestedStatus != nil {
				status = *requestedStatus
			}
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.tracking (space_id, book_id, user_id, edition_id, status)
				VALUES ($1, $2, $3, $4, $5)`, spaceID, bookID, sub, editionID, status); err != nil {
				return false, err
			}
			if err := recordStatusEvent(ctx, tx, spaceID, bookID, sub, "", status); err != nil {
				return false, err
			}
			return true, nil
		}
		if err != nil {
			return false, err
		}
		if currentVersion != version {
			return false, staleVersion("tracking_version", currentVersion)
		}
		nextStatus := currentStatus
		if requestedStatus != nil {
			nextStatus = *requestedStatus
		}
		if currentEdition == editionID && nextStatus == currentStatus {
			return false, nil
		}
		if currentEdition != editionID {
			_, err = tx.Exec(ctx, `UPDATE shelf.tracking SET edition_id = $4, status = $5, page_chapter_id = NULL, current_page = NULL,
				version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND user_id = $3`, spaceID, bookID, sub, editionID, nextStatus)
		} else {
			_, err = tx.Exec(ctx, `UPDATE shelf.tracking SET status = $4, version = version + 1, updated_at = now()
				WHERE space_id = $1 AND book_id = $2 AND user_id = $3`, spaceID, bookID, sub, nextStatus)
		}
		if err != nil {
			return false, err
		}
		if err := recordStatusEvent(ctx, tx, spaceID, bookID, sub, currentStatus, nextStatus); err != nil {
			return false, err
		}
		return true, nil
	})
}

func (r routes) deleteMine(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		var exists int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.books WHERE space_id = $1 AND id = $2 AND active`,
			spaceID, bookID).Scan(&exists); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3`, spaceID, bookID, sub); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM shelf.tracking
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3`, spaceID, bookID, sub)
		if err != nil {
			return err
		}
		if tag.RowsAffected() > 0 {
			return db.BumpRevision(ctx, tx, spaceID)
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) check(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	editionID, err := httpx.PathUUID(req, "editionId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	chapterID, err := httpx.PathUUID(req, "chapterId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Checked        *bool  `json:"checked"`
		Version        string `json:"version"`
		EditionVersion string `json:"edition_version"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	version, validVersion := httpx.ParseVersion(input.Version, false)
	editionVersion, validEdition := httpx.ParseVersion(input.EditionVersion, false)
	if !validVersion || !validEdition || input.Checked == nil {
		var fields []string
		if !validVersion {
			fields = append(fields, "version")
		}
		if !validEdition {
			fields = append(fields, "edition_version")
		}
		if input.Checked == nil {
			fields = append(fields, "checked")
		}
		httpx.WriteError(w, req, httpx.Invalid(fields...))
		return
	}
	r.write(w, req, spaceID, bookID, func(ctx context.Context, tx pgx.Tx, sub string) (bool, error) {
		var currentEditionVersion int64
		err := tx.QueryRow(ctx, `SELECT e.version FROM shelf.editions e JOIN shelf.chapters c ON c.edition_id = e.id
			WHERE e.space_id = $1 AND e.book_id = $2 AND e.id = $3 AND e.book_active
				AND c.id = $4 AND c.retired_at IS NULL FOR UPDATE OF e, c`,
			spaceID, bookID, editionID, chapterID).Scan(&currentEditionVersion)
		if err != nil {
			return false, err
		}
		var selected uuid.UUID
		var currentVersion int64
		var prevStatus ReadingStatus
		err = tx.QueryRow(ctx, `SELECT edition_id, status, version FROM shelf.tracking
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3 FOR UPDATE`, spaceID, bookID, sub).
			Scan(&selected, &prevStatus, &currentVersion)
		if err != nil {
			return false, err
		}
		if currentVersion != version || selected != editionID {
			return false, staleVersion("tracking_version", currentVersion)
		}
		if currentEditionVersion != editionVersion {
			return false, staleVersion("edition_version", currentEditionVersion)
		}
		var prevDone, totalChapters int
		if *input.Checked {
			if err := tx.QueryRow(ctx, `SELECT
				(SELECT count(*)::int FROM shelf.chapter_checks ck
					JOIN shelf.chapters c ON (c.edition_id, c.id) = (ck.edition_id, ck.chapter_id)
					WHERE ck.space_id = $1 AND ck.user_id = $3 AND ck.book_id = $2 AND ck.edition_id = $4
						AND c.retired_at IS NULL),
				(SELECT count(*)::int FROM shelf.chapters c
					WHERE c.edition_id = $4 AND c.retired_at IS NULL)`,
				spaceID, bookID, sub, editionID).Scan(&prevDone, &totalChapters); err != nil {
				return false, err
			}
		}
		query := `DELETE FROM shelf.chapter_checks
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3 AND edition_id = $4 AND chapter_id = $5`
		if *input.Checked {
			query = `INSERT INTO shelf.chapter_checks (space_id, book_id, user_id, edition_id, chapter_id)
				VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`
		}
		tag, err := tx.Exec(ctx, query, spaceID, bookID, sub, editionID, chapterID)
		if err != nil || tag.RowsAffected() == 0 {
			return false, err
		}
		var newStatus ReadingStatus
		err = tx.QueryRow(ctx, `WITH stats AS (
				SELECT
					(SELECT count(*) FROM shelf.chapters c WHERE c.edition_id = $4 AND c.retired_at IS NULL) AS total,
					(SELECT count(*) FROM shelf.chapter_checks ck
						JOIN shelf.chapters c ON (c.edition_id, c.id) = (ck.edition_id, ck.chapter_id)
						WHERE ck.space_id = $1 AND ck.user_id = $3 AND ck.book_id = $2 AND ck.edition_id = $4
							AND c.retired_at IS NULL) AS done
			), cur AS (
				SELECT ch.id
				FROM shelf.chapters ch
				WHERE ch.edition_id = $4
					AND ch.retired_at IS NULL
					AND NOT EXISTS (
						SELECT 1 FROM shelf.chapter_checks ck
						WHERE ck.space_id = $1
							AND ck.user_id = $3
							AND ck.book_id = $2
							AND ck.edition_id = $4
							AND ck.chapter_id = ch.id
					)
				ORDER BY ch.position ASC
				LIMIT 1
			)
			UPDATE shelf.tracking t SET version = t.version + 1, updated_at = now(),
				status = CASE
					WHEN (SELECT total FROM stats) > 0 AND (SELECT done FROM stats) >= (SELECT total FROM stats) THEN 'finished'
					WHEN (SELECT done FROM stats) > 0 THEN 'reading'
					ELSE 'want_to_read'
				END,
				page_chapter_id = CASE WHEN t.page_chapter_id IS DISTINCT FROM (SELECT id FROM cur) THEN NULL ELSE t.page_chapter_id END,
				current_page = CASE WHEN t.page_chapter_id IS DISTINCT FROM (SELECT id FROM cur) THEN NULL ELSE t.current_page END
			WHERE t.space_id = $1 AND t.book_id = $2 AND t.user_id = $3
			RETURNING status`, spaceID, bookID, sub, editionID).Scan(&newStatus)
		if err != nil {
			return false, err
		}
		if *input.Checked {
			newDone := prevDone + 1
			if err := recordProgressEvents(ctx, tx, spaceID, bookID, sub, prevStatus, newStatus, prevDone, newDone, totalChapters); err != nil {
				return false, err
			}
		}
		return true, nil
	})
}

type positionMode string

const (
	positionCurrent  positionMode = "current"
	positionFinished positionMode = "finished"
	positionReset    positionMode = "reset"
	positionPage     positionMode = "page"
	maxPage                       = 100000
)

type positionInput struct {
	Page           *int    `json:"page"`
	Mode           string  `json:"mode"`
	ChapterID      *string `json:"chapter_id"`
	Version        string  `json:"version"`
	EditionVersion string  `json:"edition_version"`
}

type parsedPosition struct {
	mode           positionMode
	chapterID      uuid.UUID
	version        int64
	editionVersion int64
}

func parsePositionInput(input positionInput) (parsedPosition, []string) {
	var parsed parsedPosition
	var fields []string

	switch positionMode(input.Mode) {
	case positionCurrent:
		parsed.mode = positionCurrent
		if input.ChapterID == nil {
			fields = append(fields, "chapter_id")
		} else if id, ok := httpx.ParseUUID(*input.ChapterID); !ok {
			fields = append(fields, "chapter_id")
		} else {
			parsed.chapterID = id
		}
	case positionPage:
		parsed.mode = positionPage
		if input.ChapterID != nil {
			if id, ok := httpx.ParseUUID(*input.ChapterID); !ok {
				fields = append(fields, "chapter_id")
			} else {
				parsed.chapterID = id
			}
		}
	case positionFinished, positionReset:
		parsed.mode = positionMode(input.Mode)
		if input.ChapterID != nil {
			fields = append(fields, "chapter_id")
		}
	default:
		fields = append(fields, "mode")
		if input.ChapterID != nil {
			if _, ok := httpx.ParseUUID(*input.ChapterID); !ok {
				fields = append(fields, "chapter_id")
			}
		}
	}

	if input.Page != nil && (parsed.mode != positionPage || *input.Page < 1 || *input.Page > maxPage) {
		fields = append(fields, "page")
	}

	version, validVersion := httpx.ParseVersion(input.Version, true)
	if !validVersion {
		fields = append(fields, "version")
	} else {
		parsed.version = version
	}

	editionVersion, validEdition := httpx.ParseVersion(input.EditionVersion, false)
	if !validEdition {
		fields = append(fields, "edition_version")
	} else {
		parsed.editionVersion = editionVersion
	}

	return parsed, fields
}

func (r routes) setPosition(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := BookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	editionID, err := httpx.PathUUID(req, "editionId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input positionInput
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	parsed, invalidFields := parsePositionInput(input)
	if len(invalidFields) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalidFields...))
		return
	}
	r.write(w, req, spaceID, bookID, func(ctx context.Context, tx pgx.Tx, sub string) (bool, error) {
		var currentEditionVersion int64
		var editionPages *int
		err := tx.QueryRow(ctx, `SELECT e.version, e.pages FROM shelf.editions e
			WHERE e.space_id = $1 AND e.book_id = $2 AND e.id = $3 AND e.book_active FOR UPDATE`,
			spaceID, bookID, editionID).Scan(&currentEditionVersion, &editionPages)
		if err != nil {
			return false, err
		}
		if currentEditionVersion != parsed.editionVersion {
			return false, staleVersion("edition_version", currentEditionVersion)
		}

		var selected uuid.UUID
		var currentVersion int64
		var prevStatus ReadingStatus
		needInsert := false
		err = tx.QueryRow(ctx, `SELECT edition_id, status, version FROM shelf.tracking
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3 FOR UPDATE`, spaceID, bookID, sub).
			Scan(&selected, &prevStatus, &currentVersion)
		if errors.Is(err, pgx.ErrNoRows) && parsed.version == 0 {
			needInsert = true
		} else if err != nil {
			return false, err
		} else if currentVersion != parsed.version || selected != editionID {
			return false, staleVersion("tracking_version", currentVersion)
		}

		if parsed.mode == positionPage {
			if input.Page != nil && editionPages != nil && *input.Page > *editionPages {
				return false, httpx.Invalid("page")
			}
			if parsed.chapterID == uuid.Nil {
				var totalChapters int
				if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.chapters
					WHERE edition_id = $1 AND retired_at IS NULL`, editionID).Scan(&totalChapters); err != nil {
					return false, err
				}
				if totalChapters > 0 {
					return false, httpx.Invalid("chapter_id")
				}
				if editionPages == nil || *editionPages <= 0 {
					return false, httpx.Invalid("page")
				}
				if needInsert {
					if input.Page == nil {
						return false, pgx.ErrNoRows
					}
					if _, err := tx.Exec(ctx, `INSERT INTO shelf.tracking (space_id, book_id, user_id, edition_id, status, page_chapter_id, current_page)
						VALUES ($1, $2, $3, $4, $5, NULL, $6)`, spaceID, bookID, sub, editionID, StatusReading, input.Page); err != nil {
						return false, err
					}
					if err := recordStatusEvent(ctx, tx, spaceID, bookID, sub, "", StatusReading); err != nil {
						return false, err
					}
					return true, nil
				}
				tag, err := tx.Exec(ctx, `UPDATE shelf.tracking SET version = version + 1, updated_at = now(),
					status = CASE WHEN $4::integer IS NOT NULL AND status = 'want_to_read' THEN 'reading' ELSE status END,
					page_chapter_id = NULL,
					current_page = $4
					WHERE space_id = $1 AND book_id = $2 AND user_id = $3
						AND (current_page IS DISTINCT FROM $4
							OR page_chapter_id IS NOT NULL
							OR ($4 IS NOT NULL AND status = 'want_to_read'))`,
					spaceID, bookID, sub, input.Page)
				if err != nil {
					return false, err
				}
				changed := tag.RowsAffected() > 0
				if changed && input.Page != nil && prevStatus == StatusWantToRead {
					if err := recordStatusEvent(ctx, tx, spaceID, bookID, sub, prevStatus, StatusReading); err != nil {
						return false, err
					}
				}
				return changed, nil
			}
			if needInsert {
				return false, pgx.ErrNoRows
			}
			mine, err := getMine(ctx, tx, spaceID, bookID, sub)
			if err != nil {
				return false, err
			}
			if mine.CurrentChapterID == nil || *mine.CurrentChapterID != parsed.chapterID {
				return false, staleVersion("tracking_version", currentVersion)
			}
			if input.Page == nil && mine.CurrentPage == nil {
				return false, nil
			}
			tag, err := tx.Exec(ctx, `UPDATE shelf.tracking SET version = version + 1, updated_at = now(),
				status = CASE WHEN $5::integer IS NOT NULL AND status = 'want_to_read' THEN 'reading' ELSE status END,
				page_chapter_id = CASE WHEN $5::integer IS NULL THEN NULL ELSE $4::uuid END,
				current_page = $5
				WHERE space_id = $1 AND book_id = $2 AND user_id = $3
					AND (current_page IS DISTINCT FROM $5
						OR ($5 IS NOT NULL AND page_chapter_id IS DISTINCT FROM $4)
						OR ($5 IS NOT NULL AND status = 'want_to_read'))`,
				spaceID, bookID, sub, parsed.chapterID, input.Page)
			if err != nil {
				return false, err
			}
			changed := tag.RowsAffected() > 0
			if changed && input.Page != nil && prevStatus == StatusWantToRead {
				if err := recordStatusEvent(ctx, tx, spaceID, bookID, sub, prevStatus, StatusReading); err != nil {
					return false, err
				}
			}
			return changed, nil
		}

		var prevDone, totalChapters int
		if parsed.mode == positionCurrent || parsed.mode == positionFinished {
			if err := tx.QueryRow(ctx, `SELECT
				(SELECT count(*)::int FROM shelf.chapter_checks ck
					JOIN shelf.chapters c ON (c.edition_id, c.id) = (ck.edition_id, ck.chapter_id)
					WHERE ck.space_id = $1 AND ck.user_id = $3 AND ck.book_id = $2 AND ck.edition_id = $4
						AND c.retired_at IS NULL),
				(SELECT count(*)::int FROM shelf.chapters c
					WHERE c.edition_id = $4 AND c.retired_at IS NULL)`,
				spaceID, bookID, sub, editionID).Scan(&prevDone, &totalChapters); err != nil {
				return false, err
			}
		}

		var targetPos int
		if parsed.mode == positionCurrent {
			if err := tx.QueryRow(ctx, `SELECT position FROM shelf.chapters
				WHERE edition_id = $1 AND id = $2 AND retired_at IS NULL FOR UPDATE`,
				editionID, parsed.chapterID).Scan(&targetPos); err != nil {
				return false, err
			}
		}

		nextStatus := StatusReading
		switch parsed.mode {
		case positionFinished:
			nextStatus = StatusFinished
		case positionReset:
			nextStatus = StatusWantToRead
		}

		if needInsert {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.tracking (space_id, book_id, user_id, edition_id, status)
				VALUES ($1, $2, $3, $4, $5)`, spaceID, bookID, sub, editionID, nextStatus); err != nil {
				return false, err
			}
		}

		var checksChanged bool
		var newDone int
		switch parsed.mode {
		case positionCurrent:
			delTag, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
				WHERE space_id = $1 AND book_id = $2 AND user_id = $3 AND edition_id = $4
					AND chapter_id IN (
						SELECT id FROM shelf.chapters
						WHERE edition_id = $4 AND retired_at IS NULL AND position >= $5
					)`, spaceID, bookID, sub, editionID, targetPos)
			if err != nil {
				return false, err
			}
			insTag, err := tx.Exec(ctx, `INSERT INTO shelf.chapter_checks (space_id, book_id, user_id, edition_id, chapter_id)
				SELECT $1, $2, $3, $4, c.id FROM shelf.chapters c
				WHERE c.edition_id = $4 AND c.retired_at IS NULL AND c.position < $5
				ON CONFLICT DO NOTHING`, spaceID, bookID, sub, editionID, targetPos)
			if err != nil {
				return false, err
			}
			checksChanged = delTag.RowsAffected() > 0 || insTag.RowsAffected() > 0
			newDone = prevDone + int(insTag.RowsAffected()) - int(delTag.RowsAffected())

		case positionFinished:
			insTag, err := tx.Exec(ctx, `INSERT INTO shelf.chapter_checks (space_id, book_id, user_id, edition_id, chapter_id)
				SELECT $1, $2, $3, $4, c.id FROM shelf.chapters c
				WHERE c.edition_id = $4 AND c.retired_at IS NULL
				ON CONFLICT DO NOTHING`, spaceID, bookID, sub, editionID)
			if err != nil {
				return false, err
			}
			checksChanged = insTag.RowsAffected() > 0
			newDone = totalChapters

		case positionReset:
			delTag, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_checks
				WHERE space_id = $1 AND book_id = $2 AND user_id = $3 AND edition_id = $4
					AND chapter_id IN (
						SELECT id FROM shelf.chapters
						WHERE edition_id = $4 AND retired_at IS NULL
					)`, spaceID, bookID, sub, editionID)
			if err != nil {
				return false, err
			}
			checksChanged = delTag.RowsAffected() > 0
		}

		if needInsert {
			if err := recordProgressEvents(ctx, tx, spaceID, bookID, sub, "", nextStatus, 0, newDone, totalChapters); err != nil {
				return false, err
			}
			return true, nil
		}
		var keepPageFor *uuid.UUID
		if parsed.mode == positionCurrent {
			keepPageFor = &parsed.chapterID
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.tracking SET version = version + 1, updated_at = now(),
			status = $6,
			page_chapter_id = CASE WHEN page_chapter_id = $4 THEN page_chapter_id END,
			current_page = CASE WHEN page_chapter_id = $4 THEN current_page END
			WHERE space_id = $1 AND book_id = $2 AND user_id = $3
				AND ($5 OR status IS DISTINCT FROM $6
					OR (page_chapter_id IS NOT NULL AND page_chapter_id IS DISTINCT FROM $4)
					OR ($4::uuid IS NULL AND current_page IS NOT NULL))`,
			spaceID, bookID, sub, keepPageFor, checksChanged, nextStatus)
		if err != nil {
			return false, err
		}
		changed := tag.RowsAffected() > 0
		if changed && (parsed.mode == positionCurrent || parsed.mode == positionFinished) {
			if err := recordProgressEvents(ctx, tx, spaceID, bookID, sub, prevStatus, nextStatus, prevDone, newDone, totalChapters); err != nil {
				return false, err
			}
		}
		return changed, nil
	})
}

func (r routes) write(w http.ResponseWriter, req *http.Request, spaceID, bookID uuid.UUID,
	change func(context.Context, pgx.Tx, string) (bool, error)) {
	sub := auth.Subject(req.Context())
	var mine *Mine
	err := r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		changed, err := change(ctx, tx, sub)
		if err != nil {
			return err
		}
		if changed {
			if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
				return err
			}
		}
		mine, err = getMine(ctx, tx, spaceID, bookID, sub)
		if err == nil && mine == nil {
			return httpx.Internal
		}
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, mine)
}

func milestone(done, total int) int {
	if total <= 0 || done <= 0 {
		return 0
	}
	pct := 100 * done / total
	switch {
	case pct >= 75 && pct < 100:
		return 75
	case pct >= 50 && pct < 100:
		return 50
	case pct >= 25 && pct < 100:
		return 25
	default:
		return 0
	}
}

func recordStatusEvent(ctx context.Context, tx pgx.Tx, spaceID, bookID uuid.UUID, actorID string, prev, next ReadingStatus) error {
	if next == StatusFinished && prev != StatusFinished {
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: actorID,
			BookID:  &bookID,
			Kind:    activity.KindBookFinished,
		})
	}
	if next == StatusReading && (prev == "" || prev == StatusWantToRead) {
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: actorID,
			BookID:  &bookID,
			Kind:    activity.KindBookStarted,
		})
	}
	return nil
}

func recordProgressEvents(ctx context.Context, tx pgx.Tx, spaceID, bookID uuid.UUID, actorID string, prev, next ReadingStatus, prevDone, newDone, total int) error {
	if next == StatusFinished && prev != StatusFinished {
		payload := map[string]any{}
		if total > 0 {
			payload["done"] = newDone
			payload["total"] = total
			payload["percent"] = 100
		}
		return activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: actorID,
			BookID:  &bookID,
			Kind:    activity.KindBookFinished,
			Payload: payload,
		})
	}
	if next == StatusReading && (prev == "" || prev == StatusWantToRead) {
		if err := activity.Record(ctx, tx, activity.Event{
			SpaceID: spaceID,
			ActorID: actorID,
			BookID:  &bookID,
			Kind:    activity.KindBookStarted,
		}); err != nil {
			return err
		}
	}
	if next == StatusReading && newDone > prevDone && total > 0 {
		prevM := milestone(prevDone, total)
		newM := milestone(newDone, total)
		if newM > prevM {
			return activity.Record(ctx, tx, activity.Event{
				SpaceID: spaceID,
				ActorID: actorID,
				BookID:  &bookID,
				Kind:    activity.KindChapterMilestone,
				Payload: map[string]any{
					"done":      newDone,
					"total":     total,
					"percent":   100 * newDone / total,
					"milestone": newM,
				},
			})
		}
	}
	return nil
}
