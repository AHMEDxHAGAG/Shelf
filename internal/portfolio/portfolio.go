package portfolio

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/text/unicode/norm"
)

const (
	maxHandleLength     = 40
	maxBioRunes         = 280
	maxCurrentlyReading = 12
)

var (
	errHandleTaken = &httpx.Error{
		Status:  http.StatusConflict,
		Code:    "handle_taken",
		Message: "That portfolio handle is already taken.",
	}
	errNotFound = &httpx.Error{
		Status:  http.StatusNotFound,
		Code:    "not_found",
		Message: "This reading portfolio is unavailable.",
	}

	handlePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$`)

	reservedHandles = map[string]struct{}{
		"api":       {},
		"auth":      {},
		"login":     {},
		"join":      {},
		"spaces":    {},
		"profile":   {},
		"portfolio": {},
		"settings":  {},
		"admin":     {},
		"shelf":     {},
		"health":    {},
	}
)

type PortfolioBook struct {
	BookID            uuid.UUID  `json:"book_id"`
	Title             string     `json:"title"`
	Author            string     `json:"author"`
	CoverURL          *string    `json:"cover_url"`
	EditionLabel      string     `json:"edition_label"`
	Pages             *int       `json:"pages"`
	TotalChapters     int        `json:"total_chapters"`
	CompletedChapters int        `json:"completed_chapters"`
	Percent           int        `json:"percent"`
	FinishedAt        *time.Time `json:"finished_at,omitempty"`
	LastReadAt        *time.Time `json:"last_read_at,omitempty"`
}

type PortfolioStats struct {
	BooksFinished    int `json:"books_finished"`
	CurrentlyReading int `json:"currently_reading"`
	ChaptersRead     int `json:"chapters_read"`
	PagesRead        int `json:"pages_read"`
}

type Portfolio struct {
	DisplayName      string          `json:"display_name"`
	AvatarURL        *string         `json:"avatar_url"`
	Handle           *string         `json:"handle"`
	Bio              *string         `json:"bio"`
	PortfolioPublic  bool            `json:"portfolio_public"`
	Stats            PortfolioStats  `json:"stats"`
	FinishedBooks    []PortfolioBook `json:"finished_books"`
	CurrentlyReading []PortfolioBook `json:"currently_reading"`
}

type optional[T any] struct {
	present bool
	value   *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.present = true
	return json.Unmarshal(data, &o.value)
}

type patchInput struct {
	DisplayName     optional[string] `json:"display_name"`
	AvatarJPEG      optional[string] `json:"avatar_jpeg"`
	Handle          optional[string] `json:"handle"`
	Bio             optional[string] `json:"bio"`
	PortfolioPublic optional[bool]   `json:"portfolio_public"`
}

type parsedPatch struct {
	displayName        *string
	avatar             []byte
	handlePresent      bool
	handleCleared      bool
	userSuppliedHandle bool
	handle             *string

	bioPresent bool
	bio        *string

	publicPresent bool
	publicValue   bool
}

type profileRow struct {
	DisplayName     string
	AvatarURL       *string
	Handle          *string
	Bio             *string
	PortfolioPublic bool
}

type trackedBookRow struct {
	BookID            uuid.UUID
	Title             string
	Author            string
	NormTitle         string
	NormAuthor        string
	CoverURL          *string
	EditionLabel      string
	Pages             *int
	TotalChapters     int
	CompletedChapters int
	LastReadAt        *time.Time
	CurrentPage       *int
	Status            string
}

type routes struct {
	database *db.DB
}

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/me/portfolio", r.getMine)
	mux.HandleFunc("PATCH /api/v1/me/portfolio", r.patchMine)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}", r.getPublic)
}

func RegisterPublic(mux *http.ServeMux, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/portfolios/{handle}", r.getPublic)
	mux.HandleFunc("GET "+avatarPath+"{avatarId}", r.getAvatar)
}

func isReservedHandle(handle string) bool {
	_, ok := reservedHandles[handle]
	return ok
}

func isValidHandle(handle string) bool {
	return handlePattern.MatchString(handle) && !isReservedHandle(handle)
}

func normalizeHandle(raw string) (*string, bool) {
	if strings.ContainsRune(raw, 0) {
		return nil, false
	}
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return nil, true
	}
	if !isValidHandle(trimmed) {
		return nil, false
	}
	return &trimmed, true
}

func normalizeBio(raw string) (*string, bool) {
	if strings.ContainsRune(raw, 0) {
		return nil, false
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, true
	}
	if utf8.RuneCountInString(trimmed) > maxBioRunes {
		return nil, false
	}
	return &trimmed, true
}

func parsePatchInput(input patchInput) (parsedPatch, []string, bool) {
	var parsed parsedPatch
	var invalid []string
	hasAny := input.DisplayName.present || input.AvatarJPEG.present || input.Handle.present ||
		input.Bio.present || input.PortfolioPublic.present

	if input.DisplayName.present {
		if input.DisplayName.value == nil || !httpx.ValidText(strings.TrimSpace(*input.DisplayName.value), 120) ||
			strings.ContainsAny(*input.DisplayName.value, "\r\n") {
			invalid = append(invalid, "display_name")
		} else {
			name := strings.TrimSpace(*input.DisplayName.value)
			parsed.displayName = &name
		}
	}
	if input.AvatarJPEG.present {
		if input.AvatarJPEG.value == nil {
			invalid = append(invalid, "avatar_jpeg")
		} else if avatar, ok := normalizeAvatar(*input.AvatarJPEG.value); ok {
			parsed.avatar = avatar
		} else {
			invalid = append(invalid, "avatar_jpeg")
		}
	}

	if input.Handle.present {
		parsed.handlePresent = true
		if input.Handle.value == nil {
			parsed.handleCleared = true
		} else {
			normalized, ok := normalizeHandle(*input.Handle.value)
			if !ok {
				invalid = append(invalid, "handle")
			} else if normalized == nil {
				parsed.handleCleared = true
			} else {
				parsed.handle = normalized
				parsed.userSuppliedHandle = true
			}
		}
	}

	if input.Bio.present {
		parsed.bioPresent = true
		if input.Bio.value != nil {
			normalized, ok := normalizeBio(*input.Bio.value)
			if !ok {
				invalid = append(invalid, "bio")
			} else {
				parsed.bio = normalized
			}
		}
	}

	if input.PortfolioPublic.present {
		if input.PortfolioPublic.value == nil {
			invalid = append(invalid, "portfolio_public")
		} else {
			parsed.publicPresent = true
			parsed.publicValue = *input.PortfolioPublic.value
		}
	}

	return parsed, invalid, hasAny
}

func slugifyDisplayName(name string) string {
	decomposed := norm.NFKD.String(strings.ToLower(name))
	var b strings.Builder
	lastHyphen := false
	for _, r := range decomposed {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastHyphen = false
		} else if b.Len() > 0 && !lastHyphen {
			b.WriteByte('-')
			lastHyphen = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) > maxHandleLength {
		slug = strings.TrimRight(slug[:maxHandleLength], "-")
	}
	if slug == "" {
		return "reader"
	}
	if len(slug) < 3 || isReservedHandle(slug) {
		slug = joinHandleSuffix(slug, "-reader")
	}
	return slug
}

func joinHandleSuffix(base, suffix string) string {
	maxBase := maxHandleLength - len(suffix)
	if maxBase < 1 {
		return "reader"
	}
	prefix := base
	if len(prefix) > maxBase {
		prefix = prefix[:maxBase]
	}
	prefix = strings.Trim(prefix, "-")
	if prefix == "" {
		prefix = "reader"
		if len(prefix) > maxBase {
			prefix = prefix[:maxBase]
		}
	}
	return prefix + suffix
}

func randomHexSuffix() (string, error) {
	var buf [3]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return "-" + hex.EncodeToString(buf[:]), nil
}

func isHandleUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func assignAutoHandle(ctx context.Context, tx pgx.Tx, userID, displayName string, bio *string, public bool) (string, error) {
	base := slugifyDisplayName(displayName)
	candidates := make([]string, 0, 17)
	candidates = append(candidates, base)
	for i := 2; i <= 9; i++ {
		candidates = append(candidates, joinHandleSuffix(base, fmt.Sprintf("-%d", i)))
	}
	for range 8 {
		suffix, err := randomHexSuffix()
		if err != nil {
			return "", err
		}
		candidates = append(candidates, joinHandleSuffix(base, suffix))
	}

	for _, candidate := range candidates {
		if !isValidHandle(candidate) {
			continue
		}
		sp, err := tx.Begin(ctx)
		if err != nil {
			return "", err
		}
		_, err = sp.Exec(ctx, `UPDATE shelf.profiles
			SET handle = $2, bio = $3, portfolio_public = $4
			WHERE id = $1`, userID, candidate, bio, public)
		if err == nil {
			if err := sp.Commit(ctx); err != nil {
				return "", err
			}
			return candidate, nil
		}
		_ = sp.Rollback(ctx)
		if isHandleUniqueViolation(err) {
			continue
		}
		return "", err
	}
	return "", httpx.Internal
}

func loadTrackedBooks(ctx context.Context, q db.Queryer, userID string) ([]trackedBookRow, error) {
	rows, err := q.Query(ctx, `
		WITH active_tracking AS (
			SELECT t.space_id, t.book_id, t.user_id, t.edition_id, t.status, t.current_page, t.updated_at,
				b.title, b.author, b.norm_title, b.norm_author,
				cv.public_url AS cover_url,
				e.label AS edition_label, e.pages
			FROM shelf.tracking t
			JOIN shelf.members m USING (space_id, user_id)
			JOIN shelf.books b ON (b.space_id, b.id) = (t.space_id, t.book_id)
			JOIN shelf.editions e ON (e.space_id, e.book_id, e.id) = (t.space_id, t.book_id, t.edition_id)
			LEFT JOIN shelf.covers cv ON (cv.space_id, cv.id) = (b.space_id, b.cover_id)
			WHERE t.user_id = $1 AND m.left_at IS NULL AND b.active
		),
		totals AS (
			SELECT c.edition_id, count(*)::int AS total_chapters
			FROM (SELECT DISTINCT edition_id FROM active_tracking) e
			JOIN shelf.chapters c USING (edition_id)
			WHERE c.retired_at IS NULL
			GROUP BY c.edition_id
		),
		checked AS (
			SELECT t.space_id, t.book_id,
				count(*)::int AS completed_chapters,
				max(ck.checked_at) AS last_read_at
			FROM active_tracking t
			JOIN shelf.chapter_checks ck USING (space_id, user_id, book_id, edition_id)
			JOIN shelf.chapters c ON (c.edition_id, c.id) = (ck.edition_id, ck.chapter_id)
			WHERE c.retired_at IS NULL
			GROUP BY t.space_id, t.book_id
		)
		SELECT t.book_id, t.title, t.author, t.norm_title, t.norm_author,
			t.cover_url, t.edition_label, t.pages,
			coalesce(tot.total_chapters, 0),
			coalesce(chk.completed_chapters, 0),
			coalesce(chk.last_read_at, CASE WHEN t.current_page > 0 OR t.status = 'finished' THEN t.updated_at END),
			t.current_page,
			t.status
		FROM active_tracking t
		LEFT JOIN totals tot USING (edition_id)
		LEFT JOIN checked chk USING (space_id, book_id)`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tracked []trackedBookRow
	for rows.Next() {
		var row trackedBookRow
		if err := rows.Scan(
			&row.BookID,
			&row.Title,
			&row.Author,
			&row.NormTitle,
			&row.NormAuthor,
			&row.CoverURL,
			&row.EditionLabel,
			&row.Pages,
			&row.TotalChapters,
			&row.CompletedChapters,
			&row.LastReadAt,
			&row.CurrentPage,
			&row.Status,
		); err != nil {
			return nil, err
		}
		tracked = append(tracked, row)
	}
	return tracked, rows.Err()
}

type bookKey struct {
	normTitle  string
	normAuthor string
}

func compareTimeDesc(a, b *time.Time) int {
	switch {
	case a == nil && b == nil:
		return 0
	case a != nil && b == nil:
		return -1
	case a == nil && b != nil:
		return 1
	case a.After(*b):
		return -1
	case b.After(*a):
		return 1
	default:
		return 0
	}
}

func betterFinished(candidate, current PortfolioBook) bool {
	if cmp := compareTimeDesc(candidate.LastReadAt, current.LastReadAt); cmp != 0 {
		return cmp < 0
	}
	candPages, curPages := 0, 0
	if candidate.Pages != nil {
		candPages = *candidate.Pages
	}
	if current.Pages != nil {
		curPages = *current.Pages
	}
	if candPages != curPages {
		return candPages > curPages
	}
	if (candidate.CoverURL != nil) != (current.CoverURL != nil) {
		return candidate.CoverURL != nil
	}
	return candidate.BookID.String() < current.BookID.String()
}

func betterReading(candidate, current PortfolioBook) bool {
	if candidate.Percent != current.Percent {
		return candidate.Percent > current.Percent
	}
	if cmp := compareTimeDesc(candidate.LastReadAt, current.LastReadAt); cmp != 0 {
		return cmp < 0
	}
	if candidate.CompletedChapters != current.CompletedChapters {
		return candidate.CompletedChapters > current.CompletedChapters
	}
	if (candidate.CoverURL != nil) != (current.CoverURL != nil) {
		return candidate.CoverURL != nil
	}
	return candidate.BookID.String() < current.BookID.String()
}

func buildPortfolio(profile profileRow, rows []trackedBookRow) Portfolio {
	chaptersRead := 0
	finishedByKey := make(map[bookKey]PortfolioBook)
	readingByKey := make(map[bookKey]PortfolioBook)

	for _, row := range rows {
		chaptersRead += row.CompletedChapters
		hasPageProgress := row.CurrentPage != nil && *row.CurrentPage > 0

		// Classify using explicit reading status; fall back to chapter counts only
		// for legacy rows without a status value.
		isFinished := row.Status == "finished" ||
			(row.Status == "" && row.TotalChapters > 0 && row.CompletedChapters >= row.TotalChapters)
		isReading := row.Status == "reading" ||
			(row.Status == "" && ((row.TotalChapters > 0 && row.CompletedChapters < row.TotalChapters &&
				(row.CompletedChapters > 0 || hasPageProgress)) ||
				(row.TotalChapters == 0 && hasPageProgress && row.Pages != nil && *row.Pages > 0)))

		if !isFinished && !isReading {
			continue
		}

		var lastRead *time.Time
		if row.LastReadAt != nil {
			t := row.LastReadAt.UTC()
			lastRead = &t
		}
		key := bookKey{normTitle: row.NormTitle, normAuthor: row.NormAuthor}

		if isFinished {
			var finishedAt *time.Time
			if lastRead != nil {
				t := *lastRead
				finishedAt = &t
			}
			pct := 100
			if row.TotalChapters > 0 {
				pct = 100 * row.CompletedChapters / row.TotalChapters
			}
			book := PortfolioBook{
				BookID:            row.BookID,
				Title:             row.Title,
				Author:            row.Author,
				CoverURL:          row.CoverURL,
				EditionLabel:      row.EditionLabel,
				Pages:             row.Pages,
				TotalChapters:     row.TotalChapters,
				CompletedChapters: row.CompletedChapters,
				Percent:           pct,
				FinishedAt:        finishedAt,
				LastReadAt:        lastRead,
			}
			if existing, ok := finishedByKey[key]; !ok || betterFinished(book, existing) {
				finishedByKey[key] = book
			}
			continue
		}

		pct := 0
		if row.TotalChapters > 0 {
			pct = 100 * row.CompletedChapters / row.TotalChapters
		} else if hasPageProgress && row.Pages != nil && *row.Pages > 0 {
			pct = min(100, 100*(*row.CurrentPage)/(*row.Pages))
		}
		book := PortfolioBook{
			BookID:            row.BookID,
			Title:             row.Title,
			Author:            row.Author,
			CoverURL:          row.CoverURL,
			EditionLabel:      row.EditionLabel,
			Pages:             row.Pages,
			TotalChapters:     row.TotalChapters,
			CompletedChapters: row.CompletedChapters,
			Percent:           pct,
			LastReadAt:        lastRead,
		}
		if existing, ok := readingByKey[key]; !ok || betterReading(book, existing) {
			readingByKey[key] = book
		}
	}

	finished := make([]PortfolioBook, 0, len(finishedByKey))
	for _, book := range finishedByKey {
		finished = append(finished, book)
	}
	sort.Slice(finished, func(i, j int) bool {
		if cmp := compareTimeDesc(finished[i].FinishedAt, finished[j].FinishedAt); cmp != 0 {
			return cmp < 0
		}
		if finished[i].Title != finished[j].Title {
			return finished[i].Title < finished[j].Title
		}
		return finished[i].BookID.String() < finished[j].BookID.String()
	})

	for key := range finishedByKey {
		delete(readingByKey, key)
	}

	reading := make([]PortfolioBook, 0, len(readingByKey))
	for _, book := range readingByKey {
		reading = append(reading, book)
	}
	sort.Slice(reading, func(i, j int) bool {
		if cmp := compareTimeDesc(reading[i].LastReadAt, reading[j].LastReadAt); cmp != 0 {
			return cmp < 0
		}
		if reading[i].Title != reading[j].Title {
			return reading[i].Title < reading[j].Title
		}
		return reading[i].BookID.String() < reading[j].BookID.String()
	})
	currentlyReadingCount := len(reading)
	if len(reading) > maxCurrentlyReading {
		reading = reading[:maxCurrentlyReading]
	}

	pagesRead := 0
	for _, book := range finished {
		if book.Pages != nil && *book.Pages > 0 {
			pagesRead += *book.Pages
		}
	}

	return Portfolio{
		DisplayName:     profile.DisplayName,
		AvatarURL:       profile.AvatarURL,
		Handle:          profile.Handle,
		Bio:             profile.Bio,
		PortfolioPublic: profile.PortfolioPublic,
		Stats: PortfolioStats{
			BooksFinished:    len(finished),
			CurrentlyReading: currentlyReadingCount,
			ChaptersRead:     chaptersRead,
			PagesRead:        pagesRead,
		},
		FinishedBooks:    finished,
		CurrentlyReading: reading,
	}
}

func (r routes) getMine(w http.ResponseWriter, req *http.Request) {
	sub := auth.Subject(req.Context())
	if sub == "" {
		httpx.WriteError(w, req, httpx.Unauthenticated)
		return
	}
	if r.database == nil {
		httpx.WriteError(w, req, httpx.Temporary)
		return
	}
	var result Portfolio
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var profile profileRow
		err := tx.QueryRow(ctx, `SELECT display_name, avatar_url, handle, bio, portfolio_public
			FROM shelf.profiles WHERE id = $1`, sub).
			Scan(&profile.DisplayName, &profile.AvatarURL, &profile.Handle, &profile.Bio, &profile.PortfolioPublic)
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, sub)
		if err != nil {
			return err
		}
		result = buildPortfolio(profile, tracked)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func (r routes) patchMine(w http.ResponseWriter, req *http.Request) {
	var input patchInput
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	parsed, invalidFields, hasAny := parsePatchInput(input)
	if len(invalidFields) > 0 {
		httpx.WriteError(w, req, httpx.Invalid(invalidFields...))
		return
	}
	if !hasAny {
		httpx.WriteError(w, req, httpx.Invalid("display_name", "avatar_jpeg", "handle", "bio", "portfolio_public"))
		return
	}
	sub := auth.Subject(req.Context())
	if sub == "" {
		httpx.WriteError(w, req, httpx.Unauthenticated)
		return
	}
	if r.database == nil {
		httpx.WriteError(w, req, httpx.Temporary)
		return
	}

	var result Portfolio
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		var profile profileRow
		err := tx.QueryRow(ctx, `SELECT display_name, avatar_url, handle, bio, portfolio_public
			FROM shelf.profiles WHERE id = $1 FOR UPDATE`, sub).
			Scan(&profile.DisplayName, &profile.AvatarURL, &profile.Handle, &profile.Bio, &profile.PortfolioPublic)
		if err != nil {
			return err
		}

		if parsed.displayName != nil && *parsed.displayName != profile.DisplayName {
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET display_name = $2, custom_display_name = true
				WHERE id = $1`, sub, *parsed.displayName); err != nil {
				return err
			}
			profile.DisplayName = *parsed.displayName
		}
		if parsed.avatar != nil {
			avatarID := uuid.New()
			url := avatarPath + avatarID.String()
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET avatar_url = $2, avatar_id = $3, avatar_image = $4
				WHERE id = $1`, sub, url, avatarID, parsed.avatar); err != nil {
				return err
			}
			profile.AvatarURL = &url
		}

		nextPublic := profile.PortfolioPublic
		if parsed.publicPresent {
			nextPublic = parsed.publicValue
		}

		nextBio := profile.Bio
		if parsed.bioPresent {
			nextBio = parsed.bio
		}

		nextHandle := profile.Handle
		if parsed.userSuppliedHandle {
			nextHandle = parsed.handle
		} else if parsed.handleCleared {
			nextHandle = nil
		}

		if nextPublic && nextHandle == nil {
			generated, err := assignAutoHandle(ctx, tx, sub, profile.DisplayName, nextBio, nextPublic)
			if err != nil {
				return err
			}
			nextHandle = &generated
		} else if !equalStringPtr(nextHandle, profile.Handle) || !equalStringPtr(nextBio, profile.Bio) || nextPublic != profile.PortfolioPublic {
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles
				SET handle = $2, bio = $3, portfolio_public = $4
				WHERE id = $1`, sub, nextHandle, nextBio, nextPublic); err != nil {
				if isHandleUniqueViolation(err) {
					return errHandleTaken
				}
				return err
			}
		}

		profile.Handle = nextHandle
		profile.Bio = nextBio
		profile.PortfolioPublic = nextPublic

		tracked, err := loadTrackedBooks(ctx, tx, sub)
		if err != nil {
			return err
		}
		result = buildPortfolio(profile, tracked)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func equalStringPtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func (r routes) getPublic(w http.ResponseWriter, req *http.Request) {
	handle := req.PathValue("handle")
	if !isValidHandle(handle) {
		httpx.WriteError(w, req, errNotFound)
		return
	}
	if r.database == nil {
		httpx.WriteError(w, req, httpx.Temporary)
		return
	}

	var result Portfolio
	err := r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var userID string
		var profile profileRow
		err := tx.QueryRow(ctx, `SELECT id, display_name, avatar_url, handle, bio, portfolio_public
			FROM shelf.profiles WHERE handle = $1 AND portfolio_public = true`, handle).
			Scan(&userID, &profile.DisplayName, &profile.AvatarURL, &profile.Handle, &profile.Bio, &profile.PortfolioPublic)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, userID)
		if err != nil {
			return err
		}
		result = buildPortfolio(profile, tracked)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}
