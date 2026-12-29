package discussions

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	MaxCommentRunes = 2000
	MaxNoteRunes    = 4000
	MaxQuoteRunes   = 2000
	MaxPageNumber   = 100000
)

var allowedEmojis = map[string]bool{
	"heart":     true,
	"lightbulb": true,
	"laugh":     true,
	"bookmark":  true,
}

type ReactionSummary struct {
	Emoji string `json:"emoji"`
	Count int    `json:"count"`
	Mine  bool   `json:"mine"`
}

type ChapterComment struct {
	ID          uuid.UUID         `json:"id"`
	EditionID   uuid.UUID         `json:"edition_id"`
	ChapterID   uuid.UUID         `json:"chapter_id"`
	UserID      string            `json:"user_id"`
	DisplayName string            `json:"display_name"`
	AvatarURL   *string           `json:"avatar_url"`
	Body        string            `json:"body"`
	Reactions   []ReactionSummary `json:"reactions"`
	CreatedAt   time.Time         `json:"created_at"`
	UpdatedAt   time.Time         `json:"updated_at"`
}

type ReadingNote struct {
	ID          uuid.UUID  `json:"id"`
	EditionID   *uuid.UUID `json:"edition_id"`
	ChapterID   *uuid.UUID `json:"chapter_id"`
	UserID      string     `json:"user_id"`
	DisplayName string     `json:"display_name"`
	AvatarURL   *string    `json:"avatar_url"`
	Kind        string     `json:"kind"`
	Body        string     `json:"body"`
	Quote       *string    `json:"quote"`
	PageNumber  *int       `json:"page_number"`
	IsShared    bool       `json:"is_shared"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

type BookDiscussions struct {
	CommentCounts map[string]int   `json:"comment_counts"`
	Comments      []ChapterComment `json:"comments"`
	Notes         []ReadingNote    `json:"notes"`
}

type routes struct{ database *db.DB }

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}/discussions", r.getAll)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/comments", r.createComment)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/comments/{commentId}", r.deleteComment)
	mux.HandleFunc("PUT /api/v1/spaces/{spaceId}/books/{bookId}/comments/{commentId}/reactions", r.toggleReaction)
	mux.HandleFunc("POST /api/v1/spaces/{spaceId}/books/{bookId}/notes", r.createNote)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/books/{bookId}/notes/{noteId}", r.updateNote)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/books/{bookId}/notes/{noteId}", r.deleteNote)
}

func validText(s string, maxRunes int, allowEmpty bool) bool {
	if !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
		return false
	}
	trimmed := strings.TrimSpace(s)
	if !allowEmpty && trimmed == "" {
		return false
	}
	return utf8.RuneCountInString(trimmed) <= maxRunes
}

func bookPath(req *http.Request) (uuid.UUID, uuid.UUID, error) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	bookID, err := httpx.PathUUID(req, "bookId")
	return spaceID, bookID, err
}

func ensureActiveBook(ctx context.Context, q db.Queryer, spaceID, bookID uuid.UUID) error {
	var ok int
	return q.QueryRow(ctx, `SELECT 1 FROM shelf.books WHERE space_id = $1 AND id = $2 AND active`, spaceID, bookID).Scan(&ok)
}

func loadReactions(ctx context.Context, q db.Queryer, commentIDs []uuid.UUID, sub string) (map[uuid.UUID][]ReactionSummary, error) {
	out := make(map[uuid.UUID][]ReactionSummary, len(commentIDs))
	if len(commentIDs) == 0 {
		return out, nil
	}
	ids := make([]string, len(commentIDs))
	for i, id := range commentIDs {
		ids[i] = id.String()
	}
	rows, err := q.Query(ctx, `
		SELECT comment_id, emoji, count(*)::int, bool_or(user_id = $2)
		FROM shelf.chapter_comment_reactions
		WHERE comment_id = ANY($1::uuid[])
		GROUP BY comment_id, emoji
		ORDER BY emoji`, ids, sub)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid uuid.UUID
		var rs ReactionSummary
		if err := rows.Scan(&cid, &rs.Emoji, &rs.Count, &rs.Mine); err != nil {
			return nil, err
		}
		out[cid] = append(out[cid], rs)
	}
	return out, rows.Err()
}

func (r routes) getAll(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	result := BookDiscussions{
		CommentCounts: map[string]int{},
		Comments:      []ChapterComment{},
		Notes:         []ReadingNote{},
	}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT c.id, c.edition_id, c.chapter_id, c.user_id, p.display_name, p.avatar_url,
				c.body, c.created_at, c.updated_at
			FROM shelf.chapter_comments c
			JOIN shelf.members m ON m.space_id = c.space_id AND m.user_id = c.user_id AND m.left_at IS NULL
			JOIN shelf.profiles p ON p.id = c.user_id
			WHERE c.space_id = $1 AND c.book_id = $2
			ORDER BY c.created_at ASC, c.id ASC
			LIMIT 500`, spaceID, bookID)
		if err != nil {
			return err
		}
		var commentIDs []uuid.UUID
		for rows.Next() {
			var c ChapterComment
			if err := rows.Scan(&c.ID, &c.EditionID, &c.ChapterID, &c.UserID, &c.DisplayName, &c.AvatarURL,
				&c.Body, &c.CreatedAt, &c.UpdatedAt); err != nil {
				rows.Close()
				return err
			}
			c.CreatedAt = c.CreatedAt.UTC()
			c.UpdatedAt = c.UpdatedAt.UTC()
			c.Reactions = []ReactionSummary{}
			result.CommentCounts[c.ChapterID.String()]++
			commentIDs = append(commentIDs, c.ID)
			result.Comments = append(result.Comments, c)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		rxMap, err := loadReactions(ctx, tx, commentIDs, sub)
		if err != nil {
			return err
		}
		for i := range result.Comments {
			if rx := rxMap[result.Comments[i].ID]; len(rx) > 0 {
				result.Comments[i].Reactions = rx
			}
		}

		nrows, err := tx.Query(ctx, `
			SELECT n.id, n.edition_id, n.chapter_id, n.user_id, p.display_name, p.avatar_url,
				n.kind, n.body, n.quote, n.page_number, n.is_shared, n.created_at, n.updated_at
			FROM shelf.reading_notes n
			JOIN shelf.profiles p ON p.id = n.user_id
			LEFT JOIN shelf.members m ON m.space_id = n.space_id AND m.user_id = n.user_id
			WHERE n.space_id = $1 AND n.book_id = $2
				AND (n.user_id = $3 OR (n.is_shared AND m.left_at IS NULL))
			ORDER BY n.created_at DESC, n.id DESC
			LIMIT 300`, spaceID, bookID, sub)
		if err != nil {
			return err
		}
		defer nrows.Close()
		for nrows.Next() {
			var n ReadingNote
			if err := nrows.Scan(&n.ID, &n.EditionID, &n.ChapterID, &n.UserID, &n.DisplayName, &n.AvatarURL,
				&n.Kind, &n.Body, &n.Quote, &n.PageNumber, &n.IsShared, &n.CreatedAt, &n.UpdatedAt); err != nil {
				return err
			}
			n.CreatedAt = n.CreatedAt.UTC()
			n.UpdatedAt = n.UpdatedAt.UTC()
			result.Notes = append(result.Notes, n)
		}
		return nrows.Err()
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func (r routes) createComment(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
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
		Body string `json:"body"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !validText(input.Body, MaxCommentRunes, false) {
		httpx.WriteError(w, req, httpx.Invalid("body"))
		return
	}
	sub := auth.Subject(req.Context())
	body := strings.TrimSpace(input.Body)
	var created ChapterComment
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		var ok int
		if err := tx.QueryRow(ctx, `
			SELECT 1 FROM shelf.chapters c
			JOIN shelf.editions e ON e.id = c.edition_id
			WHERE e.space_id = $1 AND e.book_id = $2 AND e.id = $3 AND c.id = $4 AND c.retired_at IS NULL`,
			spaceID, bookID, editionID, chapterID).Scan(&ok); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO shelf.chapter_comments (space_id, book_id, edition_id, chapter_id, user_id, body)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING id, edition_id, chapter_id, user_id, body, created_at, updated_at`,
			spaceID, bookID, editionID, chapterID, sub, body).
			Scan(&created.ID, &created.EditionID, &created.ChapterID, &created.UserID, &created.Body, &created.CreatedAt, &created.UpdatedAt)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT display_name, avatar_url FROM shelf.profiles WHERE id = $1`, sub).
			Scan(&created.DisplayName, &created.AvatarURL); err != nil {
			return err
		}
		created.Reactions = []ReactionSummary{}
		created.CreatedAt = created.CreatedAt.UTC()
		created.UpdatedAt = created.UpdatedAt.UTC()
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (r routes) deleteComment(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	commentID, err := httpx.PathUUID(req, "commentId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		var authorID string
		err = tx.QueryRow(ctx, `SELECT user_id FROM shelf.chapter_comments WHERE space_id = $1 AND book_id = $2 AND id = $3`,
			spaceID, bookID, commentID).Scan(&authorID)
		if err != nil {
			return err
		}
		if authorID != sub && !member.IsOwnerOrCoOwner() {
			return httpx.Forbidden
		}
		_, err = tx.Exec(ctx, `DELETE FROM shelf.chapter_comments WHERE space_id = $1 AND book_id = $2 AND id = $3`,
			spaceID, bookID, commentID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r routes) toggleReaction(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	commentID, err := httpx.PathUUID(req, "commentId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Emoji string `json:"emoji"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !allowedEmojis[input.Emoji] {
		httpx.WriteError(w, req, httpx.Invalid("emoji"))
		return
	}
	sub := auth.Subject(req.Context())
	var summary []ReactionSummary
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		var ok int
		if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.chapter_comments WHERE space_id = $1 AND book_id = $2 AND id = $3`,
			spaceID, bookID, commentID).Scan(&ok); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM shelf.chapter_comment_reactions WHERE comment_id = $1 AND user_id = $2 AND emoji = $3`,
			commentID, sub, input.Emoji)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.chapter_comment_reactions (comment_id, user_id, emoji) VALUES ($1, $2, $3)`,
				commentID, sub, input.Emoji); err != nil {
				return err
			}
		}
		rx, err := loadReactions(ctx, tx, []uuid.UUID{commentID}, sub)
		if err != nil {
			return err
		}
		summary = rx[commentID]
		if summary == nil {
			summary = []ReactionSummary{}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, summary)
}

func (r routes) createNote(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Kind       string     `json:"kind"`
		Body       string     `json:"body"`
		Quote      *string    `json:"quote"`
		PageNumber *int       `json:"page_number"`
		EditionID  *uuid.UUID `json:"edition_id"`
		ChapterID  *uuid.UUID `json:"chapter_id"`
		IsShared   bool       `json:"is_shared"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var invalid []string
	if input.Kind != "note" && input.Kind != "highlight" {
		invalid = append(invalid, "kind")
	}
	if !validText(input.Body, MaxNoteRunes, false) {
		invalid = append(invalid, "body")
	}
	var quote *string
	if input.Quote != nil {
		trimmed := strings.TrimSpace(*input.Quote)
		if trimmed != "" {
			if !validText(trimmed, MaxQuoteRunes, false) {
				invalid = append(invalid, "quote")
			} else {
				quote = &trimmed
			}
		}
	}
	if input.PageNumber != nil && (*input.PageNumber < 1 || *input.PageNumber > MaxPageNumber) {
		invalid = append(invalid, "page_number")
	}
	if input.ChapterID != nil && input.EditionID == nil {
		invalid = append(invalid, "edition_id")
	}
	if len(invalid) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalid...))
		return
	}
	sub := auth.Subject(req.Context())
	body := strings.TrimSpace(input.Body)
	var created ReadingNote
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		if input.EditionID != nil {
			var ok int
			if err := tx.QueryRow(ctx, `SELECT 1 FROM shelf.editions e
				WHERE e.space_id=$1 AND e.book_id=$2 AND e.id=$3 AND e.book_active
				AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM shelf.chapters c
					WHERE c.edition_id=e.id AND c.id=$4 AND c.retired_at IS NULL))`,
				spaceID, bookID, input.EditionID, input.ChapterID).Scan(&ok); err != nil {
				return err
			}
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO shelf.reading_notes (space_id, book_id, edition_id, chapter_id, user_id, kind, body, quote, page_number, is_shared)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			RETURNING id, edition_id, chapter_id, user_id, kind, body, quote, page_number, is_shared, created_at, updated_at`,
			spaceID, bookID, input.EditionID, input.ChapterID, sub, input.Kind, body, quote, input.PageNumber, input.IsShared).
			Scan(&created.ID, &created.EditionID, &created.ChapterID, &created.UserID, &created.Kind,
				&created.Body, &created.Quote, &created.PageNumber, &created.IsShared, &created.CreatedAt, &created.UpdatedAt)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT display_name, avatar_url FROM shelf.profiles WHERE id = $1`, sub).
			Scan(&created.DisplayName, &created.AvatarURL); err != nil {
			return err
		}
		created.CreatedAt = created.CreatedAt.UTC()
		created.UpdatedAt = created.UpdatedAt.UTC()
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (r routes) updateNote(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	noteID, err := httpx.PathUUID(req, "noteId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Body     *string `json:"body"`
		IsShared *bool   `json:"is_shared"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.Body == nil && input.IsShared == nil {
		httpx.WriteError(w, req, httpx.Invalid("body", "is_shared"))
		return
	}
	if input.Body != nil && !validText(*input.Body, MaxNoteRunes, false) {
		httpx.WriteError(w, req, httpx.Invalid("body"))
		return
	}
	sub := auth.Subject(req.Context())
	var updated ReadingNote
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		var authorID, curBody string
		var curShared bool
		if err := tx.QueryRow(ctx, `SELECT user_id, body, is_shared FROM shelf.reading_notes WHERE space_id = $1 AND book_id = $2 AND id = $3 FOR UPDATE`,
			spaceID, bookID, noteID).Scan(&authorID, &curBody, &curShared); err != nil {
			return err
		}
		if authorID != sub {
			return httpx.Forbidden
		}
		if input.Body != nil {
			curBody = strings.TrimSpace(*input.Body)
		}
		if input.IsShared != nil {
			curShared = *input.IsShared
		}
		err = tx.QueryRow(ctx, `
			UPDATE shelf.reading_notes SET body = $4, is_shared = $5, updated_at = now()
			WHERE space_id = $1 AND book_id = $2 AND id = $3
			RETURNING id, edition_id, chapter_id, user_id, kind, body, quote, page_number, is_shared, created_at, updated_at`,
			spaceID, bookID, noteID, curBody, curShared).
			Scan(&updated.ID, &updated.EditionID, &updated.ChapterID, &updated.UserID, &updated.Kind,
				&updated.Body, &updated.Quote, &updated.PageNumber, &updated.IsShared, &updated.CreatedAt, &updated.UpdatedAt)
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT display_name, avatar_url FROM shelf.profiles WHERE id = $1`, sub).
			Scan(&updated.DisplayName, &updated.AvatarURL); err != nil {
			return err
		}
		updated.CreatedAt = updated.CreatedAt.UTC()
		updated.UpdatedAt = updated.UpdatedAt.UTC()
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) deleteNote(w http.ResponseWriter, req *http.Request) {
	spaceID, bookID, err := bookPath(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	noteID, err := httpx.PathUUID(req, "noteId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		if err := ensureActiveBook(ctx, tx, spaceID, bookID); err != nil {
			return err
		}
		var authorID string
		if err := tx.QueryRow(ctx, `SELECT user_id FROM shelf.reading_notes WHERE space_id = $1 AND book_id = $2 AND id = $3`,
			spaceID, bookID, noteID).Scan(&authorID); err != nil {
			return err
		}
		if authorID != sub {
			return httpx.Forbidden
		}
		_, err = tx.Exec(ctx, `DELETE FROM shelf.reading_notes WHERE space_id = $1 AND book_id = $2 AND id = $3`,
			spaceID, bookID, noteID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
