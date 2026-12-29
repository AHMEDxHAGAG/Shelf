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
	"slices"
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
	maxHandleLength      = 40
	maxBioRunes          = 280
	maxCurrentlyReading  = 12
	maxFinishedBooks     = 100
	maxTrackedBooksQuery = 2000
	maxPinnedBooks       = 24
	maxHiddenIDs         = 500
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

type PortfolioSpace struct {
	SpaceID uuid.UUID `json:"space_id"`
	Name    string    `json:"name"`
	Hidden  bool      `json:"hidden"`
}

type PortfolioBook struct {
	BookID            uuid.UUID  `json:"book_id"`
	SpaceID           *uuid.UUID `json:"space_id,omitempty"`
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
	Pinned            bool       `json:"pinned,omitempty"`
	Hidden            bool       `json:"hidden,omitempty"`
	MyRating          *float64   `json:"my_rating,omitempty"`
	MyReview          *string    `json:"my_review,omitempty"`
	MyReviewSpoilers  bool       `json:"my_review_spoilers,omitempty"`
}

type PortfolioStats struct {
	BooksFinished    int `json:"books_finished"`
	CurrentlyReading int `json:"currently_reading"`
	ChaptersRead     int `json:"chapters_read"`
	PagesRead        int `json:"pages_read"`
}

type Portfolio struct {
	DisplayName          string           `json:"display_name"`
	AvatarURL            *string          `json:"avatar_url"`
	Handle               *string          `json:"handle"`
	Bio                  *string          `json:"bio"`
	PortfolioPublic      bool             `json:"portfolio_public"`
	ShowCurrentlyReading *bool            `json:"show_currently_reading,omitempty"`
	ShowStats            *bool            `json:"show_stats,omitempty"`
	ShowDates            *bool            `json:"show_dates,omitempty"`
	CustomDisplayName    *bool            `json:"custom_display_name,omitempty"`
	Version              string           `json:"version,omitempty"`
	Spaces               []PortfolioSpace `json:"spaces,omitempty"`
	HiddenSpaceIDs       []uuid.UUID      `json:"hidden_space_ids,omitempty"`
	HiddenBookIDs        []uuid.UUID      `json:"hidden_book_ids,omitempty"`
	PinnedBookIDs        []uuid.UUID      `json:"pinned_book_ids,omitempty"`
	Stats                PortfolioStats   `json:"stats"`
	FinishedBooks        []PortfolioBook  `json:"finished_books"`
	CurrentlyReading     []PortfolioBook  `json:"currently_reading"`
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
	Version              optional[string]   `json:"version"`
	DisplayName          optional[string]   `json:"display_name"`
	AvatarJPEG           optional[string]   `json:"avatar_jpeg"`
	Handle               optional[string]   `json:"handle"`
	Bio                  optional[string]   `json:"bio"`
	PortfolioPublic      optional[bool]     `json:"portfolio_public"`
	ShowCurrentlyReading optional[bool]     `json:"show_currently_reading"`
	ShowStats            optional[bool]     `json:"show_stats"`
	ShowDates            optional[bool]     `json:"show_dates"`
	HiddenSpaceIDs       optional[[]string] `json:"hidden_space_ids"`
	HiddenBookIDs        optional[[]string] `json:"hidden_book_ids"`
	PinnedBookIDs        optional[[]string] `json:"pinned_book_ids"`
}

type parsedPatch struct {
	versionPresent bool
	version        int64

	displayName        *string
	displayNameCleared bool

	avatar        []byte
	avatarCleared bool

	handlePresent      bool
	handleCleared      bool
	userSuppliedHandle bool
	handle             *string

	bioPresent bool
	bio        *string

	publicPresent bool
	publicValue   bool

	showReadingPresent bool
	showReadingValue   bool

	showStatsPresent bool
	showStatsValue   bool

	showDatesPresent bool
	showDatesValue   bool

	hiddenSpacesPresent bool
	hiddenSpaceIDs      []uuid.UUID

	hiddenBooksPresent bool
	hiddenBookIDs      []uuid.UUID

	pinnedBooksPresent bool
	pinnedBookIDs      []uuid.UUID
}

type profileRow struct {
	DisplayName          string
	AvatarURL            *string
	AvatarID             *uuid.UUID
	Handle               *string
	Bio                  *string
	PortfolioPublic      bool
	CustomDisplayName    bool
	PortfolioVersion     int64
	ShowCurrentlyReading bool
	ShowStats            bool
	ShowDates            bool
}

type trackedBookRow struct {
	SpaceID           uuid.UUID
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
	MyRating          *float64
	MyReview          *string
	MyReviewSpoilers  bool
}

type portfolioPrefs struct {
	spaces         []PortfolioSpace
	hiddenSpaceIDs []uuid.UUID
	hiddenBookIDs  []uuid.UUID
	pinnedBookIDs  []uuid.UUID
	hiddenSpaces   map[uuid.UUID]bool
	hiddenBooks    map[uuid.UUID]bool
	pinnedOrder    map[uuid.UUID]int
}

type routes struct {
	database *db.DB
}

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/me/portfolio", r.getMine)
	mux.HandleFunc("PATCH /api/v1/me/portfolio", r.patchMine)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}", r.getPublic)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}/recap.png", r.recapPNG)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}/preview", r.recapPreview)
}

func RegisterPublic(mux *http.ServeMux, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/portfolios/{handle}", r.getPublic)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}/recap.png", r.recapPNG)
	mux.HandleFunc("GET /api/v1/portfolios/{handle}/preview", r.recapPreview)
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

func parseUUIDList(raw *[]string, limit int) ([]uuid.UUID, bool) {
	if raw == nil || len(*raw) > limit {
		return nil, false
	}
	seen := make(map[uuid.UUID]struct{}, len(*raw))
	out := make([]uuid.UUID, 0, len(*raw))
	for _, item := range *raw {
		id, err := uuid.Parse(strings.TrimSpace(item))
		if err != nil {
			return nil, false
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out, true
}

func parsePatchInput(input patchInput) (parsedPatch, []string, bool) {
	var parsed parsedPatch
	var invalid []string
	hasAny := input.DisplayName.present || input.AvatarJPEG.present || input.Handle.present ||
		input.Bio.present || input.PortfolioPublic.present ||
		input.ShowCurrentlyReading.present || input.ShowStats.present || input.ShowDates.present ||
		input.HiddenSpaceIDs.present || input.HiddenBookIDs.present || input.PinnedBookIDs.present

	if input.Version.present {
		if input.Version.value == nil {
			invalid = append(invalid, "version")
		} else if ver, ok := httpx.ParseVersion(*input.Version.value, false); !ok {
			invalid = append(invalid, "version")
		} else {
			parsed.versionPresent = true
			parsed.version = ver
		}
	}

	if input.DisplayName.present {
		if input.DisplayName.value == nil {
			parsed.displayNameCleared = true
		} else if !httpx.ValidText(strings.TrimSpace(*input.DisplayName.value), 120) ||
			strings.ContainsAny(*input.DisplayName.value, "\r\n") {
			invalid = append(invalid, "display_name")
		} else {
			name := strings.TrimSpace(*input.DisplayName.value)
			parsed.displayName = &name
		}
	}
	if input.AvatarJPEG.present {
		if input.AvatarJPEG.value == nil {
			parsed.avatarCleared = true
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

	if input.ShowCurrentlyReading.present {
		if input.ShowCurrentlyReading.value == nil {
			invalid = append(invalid, "show_currently_reading")
		} else {
			parsed.showReadingPresent = true
			parsed.showReadingValue = *input.ShowCurrentlyReading.value
		}
	}

	if input.ShowStats.present {
		if input.ShowStats.value == nil {
			invalid = append(invalid, "show_stats")
		} else {
			parsed.showStatsPresent = true
			parsed.showStatsValue = *input.ShowStats.value
		}
	}

	if input.ShowDates.present {
		if input.ShowDates.value == nil {
			invalid = append(invalid, "show_dates")
		} else {
			parsed.showDatesPresent = true
			parsed.showDatesValue = *input.ShowDates.value
		}
	}

	if input.HiddenSpaceIDs.present {
		ids, ok := parseUUIDList(input.HiddenSpaceIDs.value, maxHiddenIDs)
		if !ok {
			invalid = append(invalid, "hidden_space_ids")
		} else {
			parsed.hiddenSpacesPresent = true
			parsed.hiddenSpaceIDs = ids
		}
	}

	if input.HiddenBookIDs.present {
		ids, ok := parseUUIDList(input.HiddenBookIDs.value, maxHiddenIDs)
		if !ok {
			invalid = append(invalid, "hidden_book_ids")
		} else {
			parsed.hiddenBooksPresent = true
			parsed.hiddenBookIDs = ids
		}
	}

	if input.PinnedBookIDs.present {
		ids, ok := parseUUIDList(input.PinnedBookIDs.value, maxPinnedBooks)
		if !ok {
			invalid = append(invalid, "pinned_book_ids")
		} else {
			parsed.pinnedBooksPresent = true
			parsed.pinnedBookIDs = ids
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

func assignAutoHandle(ctx context.Context, tx pgx.Tx, userID, displayName string, bio *string, public, showReading, showStats, showDates bool) (string, error) {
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
			SET handle = $2, bio = $3, portfolio_public = $4,
				show_currently_reading = $5, show_stats = $6, show_dates = $7
			WHERE id = $1`, userID, candidate, bio, public, showReading, showStats, showDates)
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

func loadPortfolioPrefs(ctx context.Context, q db.Queryer, userID string, includeSpaces bool) (portfolioPrefs, error) {
	prefs := portfolioPrefs{
		spaces:         make([]PortfolioSpace, 0),
		hiddenSpaceIDs: make([]uuid.UUID, 0),
		hiddenBookIDs:  make([]uuid.UUID, 0),
		pinnedBookIDs:  make([]uuid.UUID, 0),
		hiddenSpaces:   make(map[uuid.UUID]bool),
		hiddenBooks:    make(map[uuid.UUID]bool),
		pinnedOrder:    make(map[uuid.UUID]int),
	}

	hsRows, err := q.Query(ctx, `
		SELECT v.space_id
		FROM shelf.portfolio_space_visibility v
		JOIN shelf.members m ON m.space_id = v.space_id AND m.user_id = v.user_id
		WHERE v.user_id = $1 AND v.hidden AND m.left_at IS NULL
		ORDER BY v.space_id`, userID)
	if err != nil {
		return prefs, err
	}
	defer hsRows.Close()
	for hsRows.Next() {
		var id uuid.UUID
		if err := hsRows.Scan(&id); err != nil {
			return prefs, err
		}
		prefs.hiddenSpaces[id] = true
		prefs.hiddenSpaceIDs = append(prefs.hiddenSpaceIDs, id)
	}
	if err := hsRows.Err(); err != nil {
		return prefs, err
	}

	if includeSpaces {
		sRows, err := q.Query(ctx, `
			SELECT s.id, s.name, coalesce(v.hidden, false)
			FROM shelf.members m
			JOIN shelf.spaces s ON s.id = m.space_id
			LEFT JOIN shelf.portfolio_space_visibility v ON v.user_id = m.user_id AND v.space_id = m.space_id
			WHERE m.user_id = $1 AND m.left_at IS NULL
			ORDER BY s.name, s.id`, userID)
		if err != nil {
			return prefs, err
		}
		defer sRows.Close()
		for sRows.Next() {
			var item PortfolioSpace
			if err := sRows.Scan(&item.SpaceID, &item.Name, &item.Hidden); err != nil {
				return prefs, err
			}
			prefs.spaces = append(prefs.spaces, item)
		}
		if err := sRows.Err(); err != nil {
			return prefs, err
		}
	}

	bpRows, err := q.Query(ctx, `
		SELECT p.book_id, p.hidden, p.pinned
		FROM shelf.portfolio_book_prefs p
		JOIN shelf.books b ON b.id = p.book_id
		JOIN shelf.members m ON m.space_id = b.space_id AND m.user_id = p.user_id
		WHERE p.user_id = $1 AND m.left_at IS NULL AND b.active
		ORDER BY p.pinned_at DESC NULLS LAST, p.book_id`, userID)
	if err != nil {
		return prefs, err
	}
	defer bpRows.Close()
	for bpRows.Next() {
		var id uuid.UUID
		var hidden, pinned bool
		if err := bpRows.Scan(&id, &hidden, &pinned); err != nil {
			return prefs, err
		}
		if hidden {
			prefs.hiddenBooks[id] = true
			prefs.hiddenBookIDs = append(prefs.hiddenBookIDs, id)
		}
		if pinned {
			prefs.pinnedOrder[id] = len(prefs.pinnedBookIDs)
			prefs.pinnedBookIDs = append(prefs.pinnedBookIDs, id)
		}
	}
	if err := bpRows.Err(); err != nil {
		return prefs, err
	}
	sort.Slice(prefs.hiddenBookIDs, func(i, j int) bool {
		return prefs.hiddenBookIDs[i].String() < prefs.hiddenBookIDs[j].String()
	})

	return prefs, nil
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
		SELECT t.space_id, t.book_id, t.title, t.author, t.norm_title, t.norm_author,
			t.cover_url, t.edition_label, t.pages,
			coalesce(tot.total_chapters, 0),
			coalesce(chk.completed_chapters, 0),
			coalesce(chk.last_read_at, CASE WHEN t.current_page > 0 OR t.status = 'finished' THEN t.updated_at END),
			t.current_page,
			t.status,
			rev.rating::double precision,
			NULLIF(rev.body, ''),
			coalesce(rev.has_spoilers, false)
		FROM active_tracking t
		LEFT JOIN totals tot USING (edition_id)
		LEFT JOIN checked chk USING (space_id, book_id)
		LEFT JOIN shelf.book_reviews rev ON (rev.space_id, rev.book_id, rev.user_id) = (t.space_id, t.book_id, t.user_id)
		ORDER BY t.updated_at DESC, t.space_id, t.book_id
		LIMIT $2`, userID, maxTrackedBooksQuery)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tracked []trackedBookRow
	for rows.Next() {
		var row trackedBookRow
		if err := rows.Scan(
			&row.SpaceID,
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
			&row.MyRating,
			&row.MyReview,
			&row.MyReviewSpoilers,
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
	if candidate.Pinned != current.Pinned {
		return candidate.Pinned
	}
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
	profile.ShowCurrentlyReading = true
	profile.ShowStats = true
	profile.ShowDates = true
	return buildPortfolioWithPrefs(profile, rows, portfolioPrefs{}, false)
}

func buildPortfolioWithPrefs(profile profileRow, rows []trackedBookRow, prefs portfolioPrefs, isOwner bool) Portfolio {
	chaptersRead := 0
	finishedByKey := make(map[bookKey]PortfolioBook)
	readingByKey := make(map[bookKey]PortfolioBook)

	for _, row := range rows {
		spaceHidden := prefs.hiddenSpaces[row.SpaceID]
		bookHidden := prefs.hiddenBooks[row.BookID]
		if !isOwner && (spaceHidden || bookHidden) {
			continue
		}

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
		var spaceIDPtr *uuid.UUID
		if isOwner && row.SpaceID != uuid.Nil {
			sid := row.SpaceID
			spaceIDPtr = &sid
		}
		_, isPinned := prefs.pinnedOrder[row.BookID]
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
				SpaceID:           spaceIDPtr,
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
				Pinned:            isPinned,
				Hidden:            isOwner && bookHidden,
				MyRating:          row.MyRating,
				MyReview:          row.MyReview,
				MyReviewSpoilers:  row.MyReview != nil && row.MyReviewSpoilers,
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
			SpaceID:           spaceIDPtr,
			Title:             row.Title,
			Author:            row.Author,
			CoverURL:          row.CoverURL,
			EditionLabel:      row.EditionLabel,
			Pages:             row.Pages,
			TotalChapters:     row.TotalChapters,
			CompletedChapters: row.CompletedChapters,
			Percent:           pct,
			LastReadAt:        lastRead,
			Pinned:            isPinned,
			Hidden:            isOwner && bookHidden,
			MyRating:          row.MyRating,
			MyReview:          row.MyReview,
			MyReviewSpoilers:  row.MyReview != nil && row.MyReviewSpoilers,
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
		if finished[i].Pinned != finished[j].Pinned {
			return finished[i].Pinned
		}
		if finished[i].Pinned && finished[j].Pinned {
			oi, okI := prefs.pinnedOrder[finished[i].BookID]
			oj, okJ := prefs.pinnedOrder[finished[j].BookID]
			if okI && okJ && oi != oj {
				return oi < oj
			}
		}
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
	booksFinishedCount := len(finished)
	if len(finished) > maxFinishedBooks {
		finished = finished[:maxFinishedBooks]
	}

	stats := PortfolioStats{
		BooksFinished:    booksFinishedCount,
		CurrentlyReading: currentlyReadingCount,
		ChaptersRead:     chaptersRead,
		PagesRead:        pagesRead,
	}

	if !isOwner {
		if !profile.ShowDates {
			for i := range finished {
				finished[i].FinishedAt = nil
				finished[i].LastReadAt = nil
			}
			for i := range reading {
				reading[i].LastReadAt = nil
			}
		}
		if !profile.ShowCurrentlyReading {
			reading = make([]PortfolioBook, 0)
			stats.CurrentlyReading = 0
		}
		if !profile.ShowStats {
			stats = PortfolioStats{}
		}
	}

	showReading := profile.ShowCurrentlyReading
	showStats := profile.ShowStats
	showDates := profile.ShowDates

	result := Portfolio{
		DisplayName:          profile.DisplayName,
		AvatarURL:            profile.AvatarURL,
		Handle:               profile.Handle,
		Bio:                  profile.Bio,
		PortfolioPublic:      profile.PortfolioPublic,
		ShowCurrentlyReading: &showReading,
		ShowStats:            &showStats,
		ShowDates:            &showDates,
		Stats:                stats,
		FinishedBooks:        finished,
		CurrentlyReading:     reading,
	}

	if isOwner {
		customName := profile.CustomDisplayName
		result.CustomDisplayName = &customName
		if profile.PortfolioVersion > 0 {
			result.Version = httpx.Version(profile.PortfolioVersion)
		}
		result.Spaces = nonNilSlice(prefs.spaces)
		result.HiddenSpaceIDs = nonNilSlice(prefs.hiddenSpaceIDs)
		result.HiddenBookIDs = nonNilSlice(prefs.hiddenBookIDs)
		result.PinnedBookIDs = nonNilSlice(prefs.pinnedBookIDs)
	}

	return result
}

func nonNilSlice[T any](in []T) []T {
	if in == nil {
		return make([]T, 0)
	}
	return in
}

func equalUUIDSlicesUnordered(a, b []uuid.UUID) bool {
	if len(a) != len(b) {
		return false
	}
	setA := make(map[uuid.UUID]struct{}, len(a))
	for _, id := range a {
		setA[id] = struct{}{}
	}
	for _, id := range b {
		if _, ok := setA[id]; !ok {
			return false
		}
	}
	return true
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
		err := tx.QueryRow(ctx, `SELECT display_name, avatar_url, avatar_id, handle, bio, portfolio_public,
				custom_display_name, portfolio_version, show_currently_reading, show_stats, show_dates
			FROM shelf.profiles WHERE id = $1`, sub).
			Scan(&profile.DisplayName, &profile.AvatarURL, &profile.AvatarID, &profile.Handle, &profile.Bio,
				&profile.PortfolioPublic, &profile.CustomDisplayName, &profile.PortfolioVersion,
				&profile.ShowCurrentlyReading, &profile.ShowStats, &profile.ShowDates)
		if err != nil {
			return err
		}
		prefs, err := loadPortfolioPrefs(ctx, tx, sub, true)
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, sub)
		if err != nil {
			return err
		}
		result = buildPortfolioWithPrefs(profile, tracked, prefs, true)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

func uuidStrings(ids []uuid.UUID) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = id.String()
	}
	return out
}

func validateUserSpaces(ctx context.Context, tx pgx.Tx, userID string, ids []uuid.UUID) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var count int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM shelf.members
		WHERE user_id = $1 AND left_at IS NULL AND space_id = ANY($2::uuid[])`,
		userID, uuidStrings(ids)).Scan(&count); err != nil {
		return false, err
	}
	return count == len(ids), nil
}

func validateUserBooks(ctx context.Context, tx pgx.Tx, userID string, ids []uuid.UUID) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var count int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM shelf.books b
		JOIN shelf.members m ON m.space_id = b.space_id AND m.user_id = $1
		WHERE m.left_at IS NULL AND b.active AND b.id = ANY($2::uuid[])`,
		userID, uuidStrings(ids)).Scan(&count); err != nil {
		return false, err
	}
	return count == len(ids), nil
}

func syncBookPrefs(ctx context.Context, tx pgx.Tx, userID string, hiddenIDs, pinnedIDs []uuid.UUID) error {
	hiddenSet := make(map[uuid.UUID]bool, len(hiddenIDs))
	for _, id := range hiddenIDs {
		hiddenSet[id] = true
	}
	pinnedSet := make(map[uuid.UUID]bool, len(pinnedIDs))
	pinnedAt := make(map[uuid.UUID]time.Time, len(pinnedIDs))
	base := time.Now().UTC()
	for i, id := range pinnedIDs {
		pinnedSet[id] = true
		pinnedAt[id] = base.Add(-time.Duration(i) * time.Millisecond)
	}

	if _, err := tx.Exec(ctx, `DELETE FROM shelf.portfolio_book_prefs WHERE user_id = $1`, userID); err != nil {
		return err
	}

	seen := make(map[uuid.UUID]struct{}, len(hiddenIDs)+len(pinnedIDs))
	allIDs := make([]uuid.UUID, 0, len(hiddenIDs)+len(pinnedIDs))
	for _, id := range hiddenIDs {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			allIDs = append(allIDs, id)
		}
	}
	for _, id := range pinnedIDs {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			allIDs = append(allIDs, id)
		}
	}
	for _, id := range allIDs {
		var pinTS *time.Time
		if ts, ok := pinnedAt[id]; ok {
			t := ts
			pinTS = &t
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO shelf.portfolio_book_prefs (user_id, book_id, hidden, pinned, pinned_at)
			VALUES ($1, $2, $3, $4, $5)`,
			userID, id, hiddenSet[id], pinnedSet[id], pinTS); err != nil {
			return err
		}
	}
	return nil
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
		httpx.WriteError(w, req, httpx.Invalid(
			"display_name", "avatar_jpeg", "handle", "bio", "portfolio_public",
			"show_currently_reading", "show_stats", "show_dates",
			"hidden_space_ids", "hidden_book_ids", "pinned_book_ids",
		))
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
		err := tx.QueryRow(ctx, `SELECT display_name, avatar_url, avatar_id, handle, bio, portfolio_public,
				custom_display_name, portfolio_version, show_currently_reading, show_stats, show_dates
			FROM shelf.profiles WHERE id = $1 FOR UPDATE`, sub).
			Scan(&profile.DisplayName, &profile.AvatarURL, &profile.AvatarID, &profile.Handle, &profile.Bio,
				&profile.PortfolioPublic, &profile.CustomDisplayName, &profile.PortfolioVersion,
				&profile.ShowCurrentlyReading, &profile.ShowStats, &profile.ShowDates)
		if err != nil {
			return err
		}

		if parsed.versionPresent && parsed.version != profile.PortfolioVersion {
			return httpx.Stale(profile.PortfolioVersion)
		}

		if parsed.hiddenSpacesPresent {
			ok, err := validateUserSpaces(ctx, tx, sub, parsed.hiddenSpaceIDs)
			if err != nil {
				return err
			}
			if !ok {
				return httpx.Invalid("hidden_space_ids")
			}
		}
		if parsed.hiddenBooksPresent {
			ok, err := validateUserBooks(ctx, tx, sub, parsed.hiddenBookIDs)
			if err != nil {
				return err
			}
			if !ok {
				return httpx.Invalid("hidden_book_ids")
			}
		}
		if parsed.pinnedBooksPresent {
			ok, err := validateUserBooks(ctx, tx, sub, parsed.pinnedBookIDs)
			if err != nil {
				return err
			}
			if !ok {
				return httpx.Invalid("pinned_book_ids")
			}
		}

		changed := false

		if parsed.displayNameCleared {
			if profile.CustomDisplayName {
				if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET custom_display_name = false WHERE id = $1`, sub); err != nil {
					return err
				}
				profile.CustomDisplayName = false
				changed = true
			}
		} else if parsed.displayName != nil && (*parsed.displayName != profile.DisplayName || !profile.CustomDisplayName) {
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET display_name = $2, custom_display_name = true
				WHERE id = $1`, sub, *parsed.displayName); err != nil {
				return err
			}
			profile.DisplayName = *parsed.displayName
			profile.CustomDisplayName = true
			changed = true
		}

		if parsed.avatarCleared {
			if profile.AvatarURL != nil || profile.AvatarID != nil {
				if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET avatar_url = NULL, avatar_id = NULL, avatar_image = NULL
					WHERE id = $1`, sub); err != nil {
					return err
				}
				profile.AvatarURL = nil
				profile.AvatarID = nil
				changed = true
			}
		} else if parsed.avatar != nil {
			avatarID := uuid.New()
			url := avatarPath + avatarID.String()
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles SET avatar_url = $2, avatar_id = $3, avatar_image = $4
				WHERE id = $1`, sub, url, avatarID, parsed.avatar); err != nil {
				return err
			}
			profile.AvatarURL = &url
			profile.AvatarID = &avatarID
			changed = true
		}

		nextPublic := profile.PortfolioPublic
		if parsed.publicPresent {
			nextPublic = parsed.publicValue
		}

		nextShowReading := profile.ShowCurrentlyReading
		if parsed.showReadingPresent {
			nextShowReading = parsed.showReadingValue
		}

		nextShowStats := profile.ShowStats
		if parsed.showStatsPresent {
			nextShowStats = parsed.showStatsValue
		}

		nextShowDates := profile.ShowDates
		if parsed.showDatesPresent {
			nextShowDates = parsed.showDatesValue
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
			generated, err := assignAutoHandle(ctx, tx, sub, profile.DisplayName, nextBio, nextPublic, nextShowReading, nextShowStats, nextShowDates)
			if err != nil {
				return err
			}
			nextHandle = &generated
			changed = true
		} else if !equalStringPtr(nextHandle, profile.Handle) ||
			!equalStringPtr(nextBio, profile.Bio) ||
			nextPublic != profile.PortfolioPublic ||
			nextShowReading != profile.ShowCurrentlyReading ||
			nextShowStats != profile.ShowStats ||
			nextShowDates != profile.ShowDates {
			if _, err := tx.Exec(ctx, `UPDATE shelf.profiles
				SET handle = $2, bio = $3, portfolio_public = $4,
					show_currently_reading = $5, show_stats = $6, show_dates = $7
				WHERE id = $1`, sub, nextHandle, nextBio, nextPublic, nextShowReading, nextShowStats, nextShowDates); err != nil {
				if isHandleUniqueViolation(err) {
					return errHandleTaken
				}
				return err
			}
			changed = true
		}

		profile.Handle = nextHandle
		profile.Bio = nextBio
		profile.PortfolioPublic = nextPublic
		profile.ShowCurrentlyReading = nextShowReading
		profile.ShowStats = nextShowStats
		profile.ShowDates = nextShowDates

		currentPrefs, err := loadPortfolioPrefs(ctx, tx, sub, false)
		if err != nil {
			return err
		}

		if parsed.hiddenSpacesPresent && !equalUUIDSlicesUnordered(parsed.hiddenSpaceIDs, currentPrefs.hiddenSpaceIDs) {
			if _, err := tx.Exec(ctx, `DELETE FROM shelf.portfolio_space_visibility WHERE user_id = $1`, sub); err != nil {
				return err
			}
			for _, spaceID := range parsed.hiddenSpaceIDs {
				if _, err := tx.Exec(ctx, `INSERT INTO shelf.portfolio_space_visibility (user_id, space_id, hidden)
					VALUES ($1, $2, true)`, sub, spaceID); err != nil {
					return err
				}
			}
			changed = true
		}

		if parsed.hiddenBooksPresent || parsed.pinnedBooksPresent {
			nextHiddenBooks := currentPrefs.hiddenBookIDs
			if parsed.hiddenBooksPresent {
				nextHiddenBooks = parsed.hiddenBookIDs
			}
			nextPinnedBooks := currentPrefs.pinnedBookIDs
			if parsed.pinnedBooksPresent {
				nextPinnedBooks = parsed.pinnedBookIDs
			}
			hiddenChanged := parsed.hiddenBooksPresent && !equalUUIDSlicesUnordered(nextHiddenBooks, currentPrefs.hiddenBookIDs)
			pinnedChanged := parsed.pinnedBooksPresent && !slices.Equal(nextPinnedBooks, currentPrefs.pinnedBookIDs)
			if hiddenChanged || pinnedChanged {
				if err := syncBookPrefs(ctx, tx, sub, nextHiddenBooks, nextPinnedBooks); err != nil {
					return err
				}
				changed = true
			}
		}

		if changed {
			if err := tx.QueryRow(ctx, `UPDATE shelf.profiles
				SET portfolio_version = portfolio_version + 1
				WHERE id = $1
				RETURNING portfolio_version`, sub).Scan(&profile.PortfolioVersion); err != nil {
				return err
			}
		}

		prefs, err := loadPortfolioPrefs(ctx, tx, sub, true)
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, sub)
		if err != nil {
			return err
		}
		result = buildPortfolioWithPrefs(profile, tracked, prefs, true)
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
		err := tx.QueryRow(ctx, `SELECT id, display_name, avatar_url, handle, bio, portfolio_public,
				show_currently_reading, show_stats, show_dates
			FROM shelf.profiles WHERE handle = $1 AND portfolio_public = true`, handle).
			Scan(&userID, &profile.DisplayName, &profile.AvatarURL, &profile.Handle, &profile.Bio,
				&profile.PortfolioPublic, &profile.ShowCurrentlyReading, &profile.ShowStats, &profile.ShowDates)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		prefs, err := loadPortfolioPrefs(ctx, tx, userID, false)
		if err != nil {
			return err
		}
		tracked, err := loadTrackedBooks(ctx, tx, userID)
		if err != nil {
			return err
		}
		result = buildPortfolioWithPrefs(profile, tracked, prefs, false)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}
