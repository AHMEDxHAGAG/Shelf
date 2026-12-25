package portfolio

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func strPtr(s string) *string    { return &s }
func intPtr(n int) *int          { return &n }
func timePtr(t time.Time) *time.Time { return &t }

func TestSlugifyDisplayName(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  string
	}{
		{name: "standard display name", input: "Ada Reader", want: "ada-reader"},
		{name: "diacritics and punctuation", input: "É. Reader", want: "e-reader"},
		{name: "accented multi-word name", input: "José María O'Connor", want: "jose-maria-o-connor"},
		{name: "extra whitespace and symbols", input: "  Ada   Lovelace!! ", want: "ada-lovelace"},
		{name: "underscores and digits", input: "John_Doe 2026", want: "john-doe-2026"},
		{name: "non-latin falls back to reader", input: "日本語", want: "reader"},
		{name: "symbols only falls back to reader", input: "  !!! ---  ", want: "reader"},
		{name: "single char padded", input: "A", want: "a-reader"},
		{name: "two chars padded", input: "Jo", want: "jo-reader"},
		{name: "reserved admin padded", input: "Admin", want: "admin-reader"},
		{name: "reserved shelf padded", input: "Shelf", want: "shelf-reader"},
		{name: "reserved portfolio padded", input: "portfolio", want: "portfolio-reader"},
		{name: "overlong truncated to 40 chars", input: strings.Repeat("a", 50), want: strings.Repeat("a", 40)},
		{name: "overlong avoids trailing hyphen", input: strings.Repeat("a", 39) + "-b", want: strings.Repeat("a", 39)},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := slugifyDisplayName(tc.input)
			if got != tc.want {
				t.Fatalf("slugifyDisplayName(%q) = %q, want %q", tc.input, got, tc.want)
			}
			if !isValidHandle(got) {
				t.Fatalf("generated slug %q is not a valid handle", got)
			}
		})
	}
}

func TestJoinHandleSuffix(t *testing.T) {
	longBase := strings.Repeat("a", 40)
	for _, suffix := range []string{"-2", "-9", "-a1b2c3"} {
		got := joinHandleSuffix(longBase, suffix)
		if len(got) > maxHandleLength {
			t.Fatalf("joinHandleSuffix(%q, %q) length = %d > %d", longBase, suffix, len(got), maxHandleLength)
		}
		if !strings.HasSuffix(got, suffix) {
			t.Fatalf("joinHandleSuffix(%q, %q) = %q, missing suffix", longBase, suffix, got)
		}
		if !isValidHandle(got) {
			t.Fatalf("joinHandleSuffix(%q, %q) = %q is invalid", longBase, suffix, got)
		}
	}

	hyphenBoundary := strings.Repeat("a", 37) + "-bc"
	got := joinHandleSuffix(hyphenBoundary, "-2")
	if got != strings.Repeat("a", 37)+"-2" {
		t.Fatalf("joinHandleSuffix(%q, -2) = %q, want %q", hyphenBoundary, got, strings.Repeat("a", 37)+"-2")
	}
}

func TestNormalizeHandle(t *testing.T) {
	validCases := []struct {
		input string
		want  *string
	}{
		{"", nil},
		{"   ", nil},
		{"ada-reader", strPtr("ada-reader")},
		{"  Ada-Reader  ", strPtr("ada-reader")},
		{"abc", strPtr("abc")},
		{"reader-123", strPtr("reader-123")},
		{strings.Repeat("a", 40), strPtr(strings.Repeat("a", 40))},
	}
	for _, tc := range validCases {
		got, ok := normalizeHandle(tc.input)
		if !ok {
			t.Fatalf("normalizeHandle(%q) unexpectedly failed", tc.input)
		}
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Fatalf("normalizeHandle(%q) = %v, want %v", tc.input, got, tc.want)
		}
	}

	invalidCases := []string{
		"a",
		"ab",
		"-abc",
		"abc-",
		"-a-",
		"ada_reader",
		"ada.reader",
		"ada reader",
		"ada@reader",
		"ada\x00reader",
		strings.Repeat("a", 41),
		// Reserved slugs (including uppercase/whitespace variants)
		"api", "auth", "login", "join", "spaces", "profile", "portfolio", "settings", "admin", "shelf", "health",
		"ADMIN", "  Shelf  ", "API",
	}
	for _, raw := range invalidCases {
		if got, ok := normalizeHandle(raw); ok {
			t.Fatalf("normalizeHandle(%q) = %v, want invalid", raw, got)
		}
	}
}

func TestNormalizeBio(t *testing.T) {
	if got, ok := normalizeBio(""); !ok || got != nil {
		t.Fatalf("normalizeBio empty = (%v, %v), want (nil, true)", got, ok)
	}
	if got, ok := normalizeBio("   \t\n  "); !ok || got != nil {
		t.Fatalf("normalizeBio whitespace = (%v, %v), want (nil, true)", got, ok)
	}
	if got, ok := normalizeBio("  Reading sci-fi and essays.  "); !ok || got == nil || *got != "Reading sci-fi and essays." {
		t.Fatalf("normalizeBio trimmed = (%v, %v)", got, ok)
	}
	exact280 := strings.Repeat("a", 280)
	if got, ok := normalizeBio(exact280); !ok || got == nil || *got != exact280 {
		t.Fatalf("normalizeBio 280 ASCII failed")
	}
	exact280Runes := strings.Repeat("📖", 280)
	if got, ok := normalizeBio(exact280Runes); !ok || got == nil || *got != exact280Runes {
		t.Fatalf("normalizeBio 280 multibyte runes failed")
	}
	if _, ok := normalizeBio(strings.Repeat("a", 281)); ok {
		t.Fatalf("normalizeBio 281 ASCII should fail")
	}
	if _, ok := normalizeBio(strings.Repeat("📖", 281)); ok {
		t.Fatalf("normalizeBio 281 multibyte runes should fail")
	}
	if _, ok := normalizeBio("bad\x00bio"); ok {
		t.Fatalf("normalizeBio with NUL byte should fail")
	}
}

func TestBuildPortfolioDeduplicationSortingCappingAndPrivacy(t *testing.T) {
	t1 := time.Date(2026, 1, 10, 12, 0, 0, 0, time.FixedZone("UTC+2", 2*3600))
	t2 := time.Date(2026, 2, 15, 18, 30, 0, 0, time.UTC)
	t3 := time.Date(2026, 3, 20, 9, 0, 0, 0, time.UTC)

	duneOldID := uuid.New()
	duneNewID := uuid.New()
	foundationID := uuid.New()
	alphaFinishedID := uuid.New()
	readingLowID := uuid.New()
	readingHighID := uuid.New()
	zeroChaptersID := uuid.New()
	unstartedID := uuid.New()

	rows := []trackedBookRow{
		// Duplicate finished "Dune" across two spaces -> keep newer t2 (pages 600), chapters_read counts both (10 + 12 = 22)
		{
			BookID: duneOldID, Title: "Dune", Author: "Frank Herbert",
			NormTitle: "dune", NormAuthor: "frank herbert",
			EditionLabel: "Paperback", Pages: intPtr(500),
			TotalChapters: 10, CompletedChapters: 10, LastReadAt: timePtr(t1),
		},
		{
			BookID: duneNewID, Title: "Dune", Author: "Frank Herbert",
			NormTitle: "dune", NormAuthor: "frank herbert",
			CoverURL: strPtr("https://blob.example/dune.webp"),
			EditionLabel: "Deluxe", Pages: intPtr(600),
			TotalChapters: 12, CompletedChapters: 12, LastReadAt: timePtr(t2),
		},
		// Two finished books at exact same timestamp t3 -> sorted by title ASC ("Alpha" before "Foundation")
		{
			BookID: foundationID, Title: "Foundation", Author: "Isaac Asimov",
			NormTitle: "foundation", NormAuthor: "isaac asimov",
			EditionLabel: "Hardcover", Pages: intPtr(255),
			TotalChapters: 5, CompletedChapters: 5, LastReadAt: timePtr(t3),
		},
		{
			BookID: alphaFinishedID, Title: "Alpha Book", Author: "Author A",
			NormTitle: "alpha book", NormAuthor: "author a",
			EditionLabel: "Ebook", Pages: nil,
			TotalChapters: 4, CompletedChapters: 4, LastReadAt: timePtr(t3),
		},
		// Duplicate currently reading "Hyperion" -> keep highest percent (66% over 33%) even if older
		{
			BookID: readingLowID, Title: "Hyperion", Author: "Dan Simmons",
			NormTitle: "hyperion", NormAuthor: "dan simmons",
			EditionLabel: "Paperback", Pages: intPtr(482),
			TotalChapters: 6, CompletedChapters: 2, LastReadAt: timePtr(t3),
		},
		{
			BookID: readingHighID, Title: "Hyperion", Author: "Dan Simmons",
			NormTitle: "hyperion", NormAuthor: "dan simmons",
			EditionLabel: "Hardcover", Pages: intPtr(490),
			TotalChapters: 6, CompletedChapters: 4, LastReadAt: timePtr(t2),
		},
		// Ignored books: 0 total chapters and 0 completed chapters
		{
			BookID: zeroChaptersID, Title: "No TOC", Author: "Someone",
			NormTitle: "no toc", NormAuthor: "someone",
			EditionLabel: "Draft", TotalChapters: 0, CompletedChapters: 0,
		},
		{
			BookID: unstartedID, Title: "Backlog", Author: "Someone",
			NormTitle: "backlog", NormAuthor: "someone",
			EditionLabel: "Paperback", Pages: intPtr(300), TotalChapters: 10, CompletedChapters: 0,
		},
	}

	// Add 13 more unique currently reading books so total unique currently reading = 14 -> capped at 12.
	for i := range 13 {
		ts := t3.Add(time.Duration(i+1) * time.Hour)
		rows = append(rows, trackedBookRow{
			BookID:            uuid.New(),
			Title:             fmt.Sprintf("Reading %02d", i+1),
			Author:            "Author",
			NormTitle:         fmt.Sprintf("reading %02d", i+1),
			NormAuthor:        "author",
			EditionLabel:      "Edition",
			Pages:             intPtr(200),
			TotalChapters:     10,
			CompletedChapters: 1,
			LastReadAt:        timePtr(ts),
		})
	}

	p := buildPortfolio(profileRow{
		DisplayName:     "Ada Reader",
		AvatarURL:       strPtr("https://lh3.googleusercontent.com/ada"),
		Handle:          strPtr("ada-reader"),
		Bio:             strPtr("Sci-fi and classics."),
		PortfolioPublic: true,
	}, rows)

	if p.Stats.BooksFinished != 3 {
		t.Fatalf("BooksFinished = %d, want 3", p.Stats.BooksFinished)
	}
	// Total unique currently reading is 14 (Hyperion + 13 Reading XX), even though list is capped at 12.
	if p.Stats.CurrentlyReading != 14 {
		t.Fatalf("CurrentlyReading = %d, want 14 (uncapped total)", p.Stats.CurrentlyReading)
	}
	// ChaptersRead = 10 + 12 + 5 + 4 + 2 + 4 + 13*1 = 50
	if p.Stats.ChaptersRead != 50 {
		t.Fatalf("ChaptersRead = %d, want 50", p.Stats.ChaptersRead)
	}
	// PagesRead = sum of pages for deduplicated finished books = 600 + 255 + 0 = 855
	if p.Stats.PagesRead != 855 {
		t.Fatalf("PagesRead = %d, want 855", p.Stats.PagesRead)
	}

	if len(p.FinishedBooks) != 3 {
		t.Fatalf("len(FinishedBooks) = %d, want 3", len(p.FinishedBooks))
	}
	if p.FinishedBooks[0].BookID != alphaFinishedID || p.FinishedBooks[1].BookID != foundationID || p.FinishedBooks[2].BookID != duneNewID {
		t.Fatalf("unexpected finished order: %+v", p.FinishedBooks)
	}
	if p.FinishedBooks[2].Percent != 100 || p.FinishedBooks[2].FinishedAt == nil || !p.FinishedBooks[2].FinishedAt.Equal(t2) {
		t.Fatalf("unexpected finished Dune metadata: %+v", p.FinishedBooks[2])
	}

	// Currently reading should be capped at 12, newest first: Reading 13 down to Reading 02 (Hyperion at t2 dropped by cap)
	if len(p.CurrentlyReading) != 12 {
		t.Fatalf("len(CurrentlyReading) = %d, want 12", len(p.CurrentlyReading))
	}
	if p.CurrentlyReading[0].Title != "Reading 13" || p.CurrentlyReading[11].Title != "Reading 02" {
		t.Fatalf("unexpected currently reading bounds: first=%q last=%q", p.CurrentlyReading[0].Title, p.CurrentlyReading[11].Title)
	}
	if p.CurrentlyReading[0].FinishedAt != nil {
		t.Fatalf("currently reading book must have nil FinishedAt")
	}

	// Verify currently reading deduplication without cap
	dedupOnly := buildPortfolio(profileRow{DisplayName: "Ada"}, rows[:8])
	if len(dedupOnly.CurrentlyReading) != 1 || dedupOnly.CurrentlyReading[0].BookID != readingHighID || dedupOnly.CurrentlyReading[0].Percent != 66 {
		t.Fatalf("expected Hyperion dedup to keep 66%% entry, got %+v", dedupOnly.CurrentlyReading)
	}

	// Finished book key in another space must be excluded from currently_reading.
	// Book with current_page > 0 and 0 completed chapters must appear in currently_reading.
	pageOnlyID := uuid.New()
	pageOnlyTime := t3.Add(2 * time.Hour)
	dedupCross := buildPortfolio(profileRow{DisplayName: "Ada"}, []trackedBookRow{
		{
			BookID: uuid.New(), Title: "Dune", Author: "Frank Herbert",
			NormTitle: "dune", NormAuthor: "frank herbert",
			EditionLabel: "Hardcover", Pages: intPtr(600),
			TotalChapters: 10, CompletedChapters: 10, LastReadAt: timePtr(t2),
		},
		{
			BookID: uuid.New(), Title: "Dune", Author: "Frank Herbert",
			NormTitle: "dune", NormAuthor: "frank herbert",
			EditionLabel: "Audiobook", Pages: intPtr(600),
			TotalChapters: 10, CompletedChapters: 4, LastReadAt: timePtr(t3),
		},
		{
			BookID: pageOnlyID, Title: "In Progress By Page", Author: "Writer",
			NormTitle: "in progress by page", NormAuthor: "writer",
			EditionLabel: "Paperback", Pages: intPtr(240),
			TotalChapters: 8, CompletedChapters: 0, LastReadAt: timePtr(pageOnlyTime),
			CurrentPage: intPtr(15),
		},
	})
	if dedupCross.Stats.BooksFinished != 1 || dedupCross.Stats.CurrentlyReading != 1 {
		t.Fatalf("cross-space dedup/page stats = %+v, want finished=1 reading=1", dedupCross.Stats)
	}
	if len(dedupCross.CurrentlyReading) != 1 || dedupCross.CurrentlyReading[0].BookID != pageOnlyID || dedupCross.CurrentlyReading[0].Percent != 0 {
		t.Fatalf("expected page-only book in currently_reading, got %+v", dedupCross.CurrentlyReading)
	}

	// Verify empty arrays serialize as [] and JSON never contains private fields.
	empty := buildPortfolio(profileRow{DisplayName: "Empty"}, nil)
	rawEmpty, err := json.Marshal(empty)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawEmpty), `"finished_books":[]`) || !strings.Contains(string(rawEmpty), `"currently_reading":[]`) {
		t.Fatalf("empty slices did not serialize as []: %s", rawEmpty)
	}

	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{`"space_id"`, `"space_name"`, `"user_id"`} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("portfolio JSON exposed private field %s: %s", forbidden, raw)
		}
	}
	// Timestamps must be UTC (ending in Z)
	if !strings.Contains(string(raw), `"finished_at":"2026-02-15T18:30:00Z"`) {
		t.Fatalf("expected UTC finished_at in JSON: %s", raw)
	}
}

func TestPortfolioHTTPValidation(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, nil)

	type errorEnvelope struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Details struct {
				Fields []string `json:"fields"`
			} `json:"details"`
		} `json:"error"`
	}
	decodeErr := func(t *testing.T, w *httptest.ResponseRecorder) errorEnvelope {
		t.Helper()
		var env errorEnvelope
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
			t.Fatalf("decode error body %q: %v", w.Body.String(), err)
		}
		return env
	}

	patch := func(contentType, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/api/v1/me/portfolio", strings.NewReader(body))
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}

	t.Run("PATCH empty object returns 422", func(t *testing.T) {
		w := patch("application/json", `{}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		if decodeErr(t, w).Error.Code != "invalid_input" {
			t.Fatalf("unexpected error %s", w.Body)
		}
	})

	t.Run("PATCH unsupported media type", func(t *testing.T) {
		w := patch("text/plain", `{"bio":"hi"}`)
		if w.Code != http.StatusUnsupportedMediaType || decodeErr(t, w).Error.Code != "unsupported_media" {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
	})

	t.Run("PATCH unknown field rejected", func(t *testing.T) {
		w := patch("application/json", `{"bio":"hi","unknown":true}`)
		if w.Code != http.StatusBadRequest || decodeErr(t, w).Error.Code != "malformed" {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
	})

	t.Run("PATCH reserved handle returns 422", func(t *testing.T) {
		w := patch("application/json", `{"handle":"admin"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"handle"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("PATCH invalid handle format returns 422", func(t *testing.T) {
		w := patch("application/json", `{"handle":"-bad-handle-"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"handle"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("PATCH bio over 280 runes returns 422", func(t *testing.T) {
		w := patch("application/json", fmt.Sprintf(`{"bio":%q}`, strings.Repeat("x", 281)))
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"bio"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("PATCH null portfolio_public returns 422", func(t *testing.T) {
		w := patch("application/json", `{"portfolio_public":null}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"portfolio_public"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("PATCH multiple invalid fields reported", func(t *testing.T) {
		w := patch("application/json", fmt.Sprintf(`{"handle":"shelf","bio":%q,"portfolio_public":null}`, strings.Repeat("b", 281)))
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		want := []string{"handle", "bio", "portfolio_public"}
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, want) {
			t.Fatalf("fields = %v, want %v", env.Error.Details.Fields, want)
		}
	})

	t.Run("GET public portfolio invalid or reserved handle returns 404 not_found", func(t *testing.T) {
		for _, handle := range []string{"ab", "Ada-Reader", "-bad", "bad_char", "admin", "shelf", "api", "portfolio"} {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/portfolios/"+handle, nil)
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			if w.Code != http.StatusNotFound {
				t.Fatalf("handle %q: status = %d, want 404: %s", handle, w.Code, w.Body)
			}
			if got := decodeErr(t, w).Error.Code; got != "not_found" {
				t.Fatalf("handle %q: code = %q, want not_found", handle, got)
			}
		}
	})

	t.Run("GET public portfolio valid handle with nil DB returns 503", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/portfolios/ada-reader", nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusServiceUnavailable || decodeErr(t, w).Error.Code != "temporarily_unavailable" {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
	})

	t.Run("GET me portfolio without subject returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/me/portfolio", nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized || decodeErr(t, w).Error.Code != "unauthenticated" {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
	})
}

type fakeRows struct {
	idx   int
	items []func(dest ...any) error
	err   error
}

func (f *fakeRows) Close()                                       {}
func (f *fakeRows) Err() error                                   { return f.err }
func (f *fakeRows) CommandTag() pgconn.CommandTag                { return pgconn.CommandTag{} }
func (f *fakeRows) FieldDescriptions() []pgconn.FieldDescription { return nil }
func (f *fakeRows) Next() bool {
	if f.idx >= len(f.items) {
		return false
	}
	f.idx++
	return true
}
func (f *fakeRows) Scan(dest ...any) error { return f.items[f.idx-1](dest...) }
func (f *fakeRows) Values() ([]any, error) { return nil, nil }
func (f *fakeRows) RawValues() [][]byte    { return nil }
func (f *fakeRows) Conn() *pgx.Conn        { return nil }

type fakeQueryer struct {
	rows pgx.Rows
	sql  string
}

func (q *fakeQueryer) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, nil
}
func (q *fakeQueryer) Query(_ context.Context, sql string, _ ...any) (pgx.Rows, error) {
	q.sql = sql
	return q.rows, nil
}
func (q *fakeQueryer) QueryRow(context.Context, string, ...any) pgx.Row { return nil }

func TestLoadTrackedBooksQuery(t *testing.T) {
	spaceID := uuid.New()
	bookID := uuid.New()
	now := time.Now().UTC().Truncate(time.Second)

	q := &fakeQueryer{
		rows: &fakeRows{
			items: []func(dest ...any) error{
				func(dest ...any) error {
					*(dest[0].(*uuid.UUID)) = spaceID
					*(dest[1].(*uuid.UUID)) = bookID
					*(dest[2].(*string)) = "Dune"
					*(dest[3].(*string)) = "Frank Herbert"
					*(dest[4].(*string)) = "dune"
					*(dest[5].(*string)) = "frank herbert"
					*(dest[6].(**string)) = strPtr("https://blob.example/dune.webp")
					*(dest[7].(*string)) = "Hardcover"
					*(dest[8].(**int)) = intPtr(688)
					*(dest[9].(*int)) = 10
					*(dest[10].(*int)) = 10
					*(dest[11].(**time.Time)) = &now
					*(dest[12].(**int)) = intPtr(12)
					*(dest[13].(*string)) = "finished"
					return nil
				},
			},
		},
	}

	got, err := loadTrackedBooks(context.Background(), q, "user_1")
	if err != nil {
		t.Fatalf("loadTrackedBooks error: %v", err)
	}
	for _, snippet := range []string{"t.space_id", "m.left_at IS NULL", "b.active", "c.retired_at IS NULL", "shelf.covers", "max(ck.checked_at)", "current_page", "t.status"} {
		if !strings.Contains(q.sql, snippet) {
			t.Fatalf("expected SQL to contain %q, got:\n%s", snippet, q.sql)
		}
	}
	if len(got) != 1 || got[0].SpaceID != spaceID || got[0].BookID != bookID || got[0].Pages == nil || *got[0].Pages != 688 || got[0].Status != "finished" {
		t.Fatalf("unexpected rows: %+v", got)
	}
}

func TestBuildPortfolioFiltersByReadingStatus(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	profile := profileRow{DisplayName: "Ada"}
	rows := []trackedBookRow{
		{BookID: uuid.New(), Title: "Want", Author: "A", NormTitle: "want", NormAuthor: "a", EditionLabel: "Ed", TotalChapters: 10, CompletedChapters: 0, Status: "want_to_read"},
		{BookID: uuid.New(), Title: "Reading", Author: "B", NormTitle: "reading", NormAuthor: "b", EditionLabel: "Ed", TotalChapters: 10, CompletedChapters: 4, LastReadAt: &now, Status: "reading"},
		{BookID: uuid.New(), Title: "Paused", Author: "C", NormTitle: "paused", NormAuthor: "c", EditionLabel: "Ed", TotalChapters: 10, CompletedChapters: 5, LastReadAt: &now, Status: "paused"},
		{BookID: uuid.New(), Title: "Dropped", Author: "D", NormTitle: "dropped", NormAuthor: "d", EditionLabel: "Ed", TotalChapters: 10, CompletedChapters: 2, LastReadAt: &now, Status: "dnf"},
		{BookID: uuid.New(), Title: "Done Zero", Author: "E", NormTitle: "done zero", NormAuthor: "e", EditionLabel: "Ed", Pages: intPtr(200), TotalChapters: 0, CompletedChapters: 0, LastReadAt: &now, Status: "finished"},
		{BookID: uuid.New(), Title: "Page Zero", Author: "F", NormTitle: "page zero", NormAuthor: "f", EditionLabel: "Ed", Pages: intPtr(200), TotalChapters: 0, CompletedChapters: 0, CurrentPage: intPtr(70), LastReadAt: &now, Status: "reading"},
	}
	p := buildPortfolio(profile, rows)
	if len(p.FinishedBooks) != 1 || p.FinishedBooks[0].Title != "Done Zero" || p.FinishedBooks[0].Percent != 100 {
		t.Fatalf("unexpected finished books: %+v", p.FinishedBooks)
	}
	if len(p.CurrentlyReading) != 2 {
		t.Fatalf("unexpected currently reading count: %+v", p.CurrentlyReading)
	}
	byTitle := make(map[string]PortfolioBook)
	for _, b := range p.CurrentlyReading {
		byTitle[b.Title] = b
	}
	if byTitle["Reading"].Percent != 40 || byTitle["Page Zero"].Percent != 35 {
		t.Fatalf("unexpected currently reading percents: %+v", p.CurrentlyReading)
	}
	if p.Stats.BooksFinished != 1 || p.Stats.CurrentlyReading != 2 || p.Stats.PagesRead != 200 || p.Stats.ChaptersRead != 11 {
		t.Fatalf("unexpected stats: %+v", p.Stats)
	}
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func testIntegrationDB(t *testing.T) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("TEST_DATABASE_URL")
	}
	if dsn == "" {
		t.Skip("set SHELF_TEST_DATABASE_URL to an empty local PostgreSQL database")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	if !strings.HasPrefix(cfg.Host, "/") && cfg.Host != "127.0.0.1" && cfg.Host != "::1" && cfg.Host != "localhost" {
		t.Fatal("integration tests require a local PostgreSQL database")
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil {
		t.Fatal(err)
	}
	if exists {
		t.Fatal("the integration database must start without a shelf schema")
	}

	migrationFiles := []string{
		"migrations/0001_shelf.up.sql",
		"migrations/0002_cover_attempts.up.sql",
		"migrations/0003_reader_portfolio.up.sql",
		"migrations/0004_reading_page.up.sql",
		"migrations/0005_profile_identity.up.sql",
		"migrations/0008_reading_status.up.sql",
		"migrations/0009_page_tracking.up.sql",
		"migrations/0011_portfolio_controls.up.sql",
		"migrations/0012_collections.up.sql",
		"migrations/0013_reviews.up.sql",
		"migrations/0014_activity.up.sql",
	}
	for _, file := range migrationFiles {
		script, err := migrations.Migrations.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec(t.Context(), string(script)); err != nil {
			t.Fatalf("apply %s: %v", file, err)
		}
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		for _, file := range []string{
			"migrations/0014_activity.down.sql",
			"migrations/0013_reviews.down.sql",
			"migrations/0012_collections.down.sql",
			"migrations/0011_portfolio_controls.down.sql",
			"migrations/0009_page_tracking.down.sql",
			"migrations/0008_reading_status.down.sql",
			"migrations/0005_profile_identity.down.sql",
			"migrations/0004_reading_page.down.sql",
			"migrations/0003_reader_portfolio.down.sql",
			"migrations/0002_cover_attempts.down.sql",
			"migrations/0001_shelf.down.sql",
		} {
			script, err := migrations.Migrations.ReadFile(file)
			if err != nil {
				t.Error(err)
				continue
			}
			if _, err := database.Exec(ctx, string(script)); err != nil {
				t.Errorf("rollback %s: %v", file, err)
			}
		}
	})
	return database
}

func TestNormalizeAvatarQualityStepDown(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	img := image.NewRGBA(image.Rect(0, 0, 384, 384))
	for y := 0; y < 384; y += 2 {
		for x := 0; x < 384; x += 2 {
			c := color.RGBA{
				R: uint8(rng.Intn(256)),
				G: uint8(rng.Intn(256)),
				B: uint8(rng.Intn(256)),
				A: 255,
			}
			img.SetRGBA(x, y, c)
			img.SetRGBA(x+1, y, c)
			img.SetRGBA(x, y+1, c)
			img.SetRGBA(x+1, y+1, c)
		}
	}

	var q80 bytes.Buffer
	if err := jpeg.Encode(&q80, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	var src bytes.Buffer
	// Pick a client-compressed JPEG under 96KB that would exceed 96KB if blindly re-encoded at quality 80.
	found := false
	for _, q := range []int{70, 65, 60, 55, 50, 45} {
		src.Reset()
		if err := jpeg.Encode(&src, img, &jpeg.Options{Quality: q}); err != nil {
			t.Fatal(err)
		}
		if src.Len() <= maxAvatarBytes {
			decoded, err := jpeg.Decode(bytes.NewReader(src.Bytes()))
			if err != nil {
				t.Fatal(err)
			}
			var re80 bytes.Buffer
			if err := jpeg.Encode(&re80, decoded, &jpeg.Options{Quality: 80}); err != nil {
				t.Fatal(err)
			}
			if re80.Len() > maxAvatarBytes {
				found = true
				break
			}
		}
	}
	if !found {
		t.Fatalf("failed to construct test image where q80 > %d bytes (raw q80=%d)", maxAvatarBytes, q80.Len())
	}

	out, ok := normalizeAvatar(base64.StdEncoding.EncodeToString(src.Bytes()))
	if !ok {
		t.Fatalf("normalizeAvatar rejected valid %d-byte JPEG that required quality step-down", src.Len())
	}
	if len(out) == 0 || len(out) > maxAvatarBytes {
		t.Fatalf("normalized avatar size = %d, want 1..%d", len(out), maxAvatarBytes)
	}
}

func TestPortfolioIntegration(t *testing.T) {
	database := testIntegrationDB(t)
	ctx := t.Context()

	space1, space2, leftSpace := uuid.New(), uuid.New(), uuid.New()
	book1, book1Dup, book2, trashedBook, leftBook := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	ed1, ed1Dup, ed2, trashedEd, leftEd := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	ch1a, ch1b, ch1Retired := uuid.New(), uuid.New(), uuid.New()
	ch1DupA, ch1DupB := uuid.New(), uuid.New()
	ch2a, ch2b, ch2c := uuid.New(), uuid.New(), uuid.New()
	trashedCh, leftCh := uuid.New(), uuid.New()

	tx, err := database.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t1 := time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
	t3 := time.Date(2026, 4, 1, 10, 0, 0, 0, time.UTC)

	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO shelf.profiles (id, display_name, avatar_url)
			VALUES ('ada1', 'Ada Reader', 'https://lh3.googleusercontent.com/ada1'),
			       ('ada2', 'Ada Reader', NULL),
			       ('bob', 'Bob', NULL)`, nil},
		{`INSERT INTO shelf.spaces (id, name, owner_witness)
			VALUES ($1, 'Club One', 'ada1'), ($2, 'Club Two', 'ada1'), ($3, 'Left Club', 'bob')`,
			[]any{space1, space2, leftSpace}},
		{`INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress, left_at)
			VALUES ($1, 'ada1', true, true, true, true, true, true, NULL),
			       ($2, 'ada1', true, true, true, true, true, true, NULL),
			       ($3, 'bob', true, true, true, true, true, true, NULL),
			       ($3, 'ada1', false, false, false, false, false, true, now())`,
			[]any{space1, space2, leftSpace}},
		{`INSERT INTO shelf.books (id, space_id, title, author, norm_title, norm_author, created_by, deleted_at, deleted_by)
			VALUES ($1, $6, 'Dune', 'Frank Herbert', 'dune', 'frank herbert', 'ada1', NULL, NULL),
			       ($2, $7, 'Dune', 'Frank Herbert', 'dune', 'frank herbert', 'ada1', NULL, NULL),
			       ($3, $6, 'Hyperion', 'Dan Simmons', 'hyperion', 'dan simmons', 'ada1', NULL, NULL),
			       ($4, $6, 'Trashed Book', 'Ghost', 'trashed book', 'ghost', 'ada1', now(), 'ada1'),
			       ($5, $8, 'Left Space Book', 'Other', 'left space book', 'other', 'bob', NULL, NULL)`,
			[]any{book1, book1Dup, book2, trashedBook, leftBook, space1, space2, leftSpace}},
		{`INSERT INTO shelf.editions (id, space_id, book_id, book_active, label, pages, toc_source)
			VALUES ($1, $6, $9, true, 'Paperback', 500, 'manual'),
			       ($2, $7, $10, true, 'Hardcover', 688, 'manual'),
			       ($3, $6, $11, true, 'Paperback', 482, 'manual'),
			       ($4, $6, $12, false, 'Trashed Ed', 200, 'manual'),
			       ($5, $8, $13, true, 'Left Ed', 300, 'manual')`,
			[]any{ed1, ed1Dup, ed2, trashedEd, leftEd, space1, space2, leftSpace, book1, book1Dup, book2, trashedBook, leftBook}},
		{`INSERT INTO shelf.chapters (id, edition_id, title, position, retired_at)
			VALUES ($1, $11, 'Ch 1', 0, NULL),
			       ($2, $11, 'Ch 2', 1, NULL),
			       ($3, $11, 'Retired', 2, now()),
			       ($4, $12, 'Ch 1', 0, NULL),
			       ($5, $12, 'Ch 2', 1, NULL),
			       ($6, $13, 'Part 1', 0, NULL),
			       ($7, $13, 'Part 2', 1, NULL),
			       ($8, $13, 'Part 3', 2, NULL),
			       ($9, $14, 'Ch 1', 0, NULL),
			       ($10, $15, 'Ch 1', 0, NULL)`,
			[]any{ch1a, ch1b, ch1Retired, ch1DupA, ch1DupB, ch2a, ch2b, ch2c, trashedCh, leftCh, ed1, ed1Dup, ed2, trashedEd, leftEd}},
		{`INSERT INTO shelf.tracking (space_id, user_id, book_id, edition_id, status)
			VALUES ($1, 'ada1', $4, $9, 'finished'),
			       ($2, 'ada1', $5, $10, 'finished'),
			       ($1, 'ada1', $6, $11, 'reading'),
			       ($1, 'ada1', $7, $12, 'reading'),
			       ($3, 'ada1', $8, $13, 'finished')`,
			[]any{space1, space2, leftSpace, book1, book1Dup, book2, trashedBook, leftBook, ed1, ed1Dup, ed2, trashedEd, leftEd}},
		{`INSERT INTO shelf.chapter_checks (space_id, user_id, book_id, edition_id, chapter_id, checked_at)
			VALUES ($1, 'ada1', $4, $9, $14, $21),
			       ($1, 'ada1', $4, $9, $15, $21),
			       ($1, 'ada1', $4, $9, $16, $21),
			       ($2, 'ada1', $5, $10, $17, $22),
			       ($2, 'ada1', $5, $10, $18, $22),
			       ($1, 'ada1', $6, $11, $19, $23),
			       ($1, 'ada1', $7, $12, $20, $23),
			       ($3, 'ada1', $8, $13, $24, $23)`,
			[]any{space1, space2, leftSpace, book1, book1Dup, book2, trashedBook, leftBook, ed1, ed1Dup, ed2, trashedEd, leftEd,
				ch1a, ch1b, ch1Retired, ch1DupA, ch1DupB, ch2a, trashedCh, t1, t2, t3, leftCh}},
	} {
		if _, err := tx.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			_ = tx.Rollback(ctx)
			t.Fatalf("seed failed (%s): %v", stmt.sql, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	protectedMux := http.NewServeMux()
	router := policy.Router{Mux: protectedMux, DB: database, Subject: auth.Subject}
	Register(router, database)
	protectedHandler := auth.Authenticate(staticVerifier{}, protectedMux)

	publicMux := http.NewServeMux()
	RegisterPublic(publicMux, database)

	callProtected := func(method, path, user, body string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+user)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		protectedHandler.ServeHTTP(w, req)
		if w.Code != wantStatus {
			t.Fatalf("%s %s as %s: status=%d, want %d; body=%s", method, path, user, w.Code, wantStatus, w.Body.String())
		}
		return w
	}

	callPublic := func(handle string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/portfolios/"+handle, nil)
		w := httptest.NewRecorder()
		publicMux.ServeHTTP(w, req)
		if w.Code != wantStatus {
			t.Fatalf("GET /api/v1/portfolios/%s: status=%d, want %d; body=%s", handle, w.Code, wantStatus, w.Body.String())
		}
		return w
	}

	decodePortfolio := func(w *httptest.ResponseRecorder) Portfolio {
		t.Helper()
		var p Portfolio
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatalf("decode portfolio: %v (%s)", err, w.Body.String())
		}
		return p
	}

	// 1. Unknown profile returns 404 unavailable.
	callProtected("GET", "/api/v1/me/portfolio", "unknown", "", 404)

	// 2. Initial GET /api/v1/me/portfolio returns private portfolio with accurate stats.
	p := decodePortfolio(callProtected("GET", "/api/v1/me/portfolio", "ada1", "", 200))
	if p.PortfolioPublic || p.Handle != nil || p.Bio != nil {
		t.Fatalf("expected initial private portfolio, got %+v", p)
	}
	// Finished: Dune (deduplicated -> ed1Dup 688 pages at t2). Currently reading: Hyperion (1/3 = 33%).
	// ChaptersRead: 2 (book1) + 2 (book1Dup) + 1 (book2) = 5 (retired chapter, trashed book, left space all excluded!).
	if p.Stats.BooksFinished != 1 || p.Stats.CurrentlyReading != 1 || p.Stats.ChaptersRead != 5 || p.Stats.PagesRead != 688 {
		t.Fatalf("unexpected stats: %+v", p.Stats)
	}
	if len(p.FinishedBooks) != 1 || p.FinishedBooks[0].BookID != book1Dup || p.FinishedBooks[0].Percent != 100 {
		t.Fatalf("unexpected finished books: %+v", p.FinishedBooks)
	}
	if len(p.CurrentlyReading) != 1 || p.CurrentlyReading[0].BookID != book2 || p.CurrentlyReading[0].Percent != 33 {
		t.Fatalf("unexpected currently reading: %+v", p.CurrentlyReading)
	}

	// 3. Publish ada1 without supplying handle -> auto-generates "ada-reader".
	p = decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "ada1", `{"portfolio_public":true,"bio":"  Sci-fi enthusiast  "}`, 200))
	if !p.PortfolioPublic || p.Handle == nil || *p.Handle != "ada-reader" || p.Bio == nil || *p.Bio != "Sci-fi enthusiast" {
		t.Fatalf("unexpected published ada1 portfolio: %+v", p)
	}

	// 4. Unauthenticated public fetch returns portfolio cleanly (currently_reading defaults private).
	pub := decodePortfolio(callPublic("ada-reader", 200))
	if pub.DisplayName != "Ada Reader" ||
		pub.Stats.BooksFinished != p.Stats.BooksFinished ||
		pub.Stats.PagesRead != p.Stats.PagesRead ||
		pub.Stats.ChaptersRead != p.Stats.ChaptersRead ||
		pub.Stats.CurrentlyReading != 0 ||
		len(pub.CurrentlyReading) != 0 ||
		len(pub.FinishedBooks) != 1 {
		t.Fatalf("public portfolio mismatch: %+v", pub)
	}

	// 5. Publish ada2 (same DisplayName "Ada Reader") -> auto-generates "ada-reader-2".
	p2 := decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "ada2", `{"portfolio_public":true}`, 200))
	if !p2.PortfolioPublic || p2.Handle == nil || *p2.Handle != "ada-reader-2" {
		t.Fatalf("expected auto-generated ada-reader-2 for ada2, got %+v", p2)
	}

	// 6. bob tries to claim taken handle "ada-reader" -> 409 handle_taken.
	wConflict := callProtected("PATCH", "/api/v1/me/portfolio", "bob", `{"handle":"ADA-READER"}`, 409)
	if !strings.Contains(wConflict.Body.String(), `"code":"handle_taken"`) ||
		!strings.Contains(wConflict.Body.String(), `"That portfolio handle is already taken."`) {
		t.Fatalf("unexpected 409 response: %s", wConflict.Body.String())
	}

	// 7. Make ada1 private and clear handle + bio -> public endpoint returns 404 not_found.
	p = decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "ada1", `{"portfolio_public":false,"handle":"","bio":"   "}`, 200))
	if p.PortfolioPublic || p.Handle != nil || p.Bio != nil {
		t.Fatalf("expected cleared private portfolio, got %+v", p)
	}
	wNotFound := callPublic("ada-reader", 404)
	if !strings.Contains(wNotFound.Body.String(), `"code":"not_found"`) {
		t.Fatalf("expected not_found on private/cleared handle, got %s", wNotFound.Body.String())
	}

	// 8. Private portfolio with custom handle returns 404 on public endpoint until made public.
	p = decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "bob", `{"handle":"bob-reads","portfolio_public":false}`, 200))
	if p.PortfolioPublic || p.Handle == nil || *p.Handle != "bob-reads" {
		t.Fatalf("unexpected bob private portfolio: %+v", p)
	}
	callPublic("bob-reads", 404)
	callProtected("PATCH", "/api/v1/me/portfolio", "bob", `{"portfolio_public":true}`, 200)
	callPublic("bob-reads", 200)

	// 9. Keeping own handle while updating bio (including exact 280 multibyte runes) succeeds with 200.
	longBio := strings.Repeat("📖", 280)
	p = decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "bob", fmt.Sprintf(`{"handle":"bob-reads","bio":%q}`, longBio), 200))
	if p.Handle == nil || *p.Handle != "bob-reads" || p.Bio == nil || *p.Bio != longBio {
		t.Fatalf("expected bob self-update with 280-rune bio to succeed, got %+v", p)
	}

	// 10. Publishing with explicit empty handle string auto-generates a clean handle instead of leaving NULL.
	p = decodePortfolio(callProtected("PATCH", "/api/v1/me/portfolio", "ada1", `{"handle":"","portfolio_public":true}`, 200))
	if !p.PortfolioPublic || p.Handle == nil || *p.Handle != "ada-reader" {
		t.Fatalf("expected empty handle + portfolio_public=true to auto-generate ada-reader, got %+v", p)
	}
	pub = decodePortfolio(callPublic("ada-reader", 200))
	if pub.Handle == nil || *pub.Handle != "ada-reader" {
		t.Fatalf("expected public lookup for regenerated ada-reader, got %+v", pub)
	}
}

func TestPortfolioControlsParsingAndPrivacy(t *testing.T) {
	t.Run("explicit null clears allowed for display_name and avatar_jpeg", func(t *testing.T) {
		var input patchInput
		if err := json.Unmarshal([]byte(`{"display_name":null,"avatar_jpeg":null}`), &input); err != nil {
			t.Fatal(err)
		}
		parsed, invalid, hasAny := parsePatchInput(input)
		if len(invalid) != 0 || !hasAny || !parsed.displayNameCleared || !parsed.avatarCleared {
			t.Fatalf("unexpected parse result: parsed=%+v invalid=%v hasAny=%v", parsed, invalid, hasAny)
		}
	})

	t.Run("empty string still rejected for avatar_jpeg and display_name", func(t *testing.T) {
		var input patchInput
		if err := json.Unmarshal([]byte(`{"display_name":"  ","avatar_jpeg":""}`), &input); err != nil {
			t.Fatal(err)
		}
		_, invalid, _ := parsePatchInput(input)
		if !reflect.DeepEqual(invalid, []string{"display_name", "avatar_jpeg"}) {
			t.Fatalf("invalid = %v, want [display_name avatar_jpeg]", invalid)
		}
	})

	t.Run("version alone has no mutation fields", func(t *testing.T) {
		var input patchInput
		if err := json.Unmarshal([]byte(`{"version":"2"}`), &input); err != nil {
			t.Fatal(err)
		}
		parsed, invalid, hasAny := parsePatchInput(input)
		if len(invalid) != 0 || hasAny || !parsed.versionPresent || parsed.version != 2 {
			t.Fatalf("unexpected parse result: parsed=%+v invalid=%v hasAny=%v", parsed, invalid, hasAny)
		}
	})

	t.Run("invalid version and privacy fields rejected", func(t *testing.T) {
		var input patchInput
		if err := json.Unmarshal([]byte(`{"version":"0","show_currently_reading":null,"show_stats":null,"show_dates":null,"hidden_space_ids":["bad"],"hidden_book_ids":null,"pinned_book_ids":["bad"]}`), &input); err != nil {
			t.Fatal(err)
		}
		_, invalid, _ := parsePatchInput(input)
		want := []string{"version", "show_currently_reading", "show_stats", "show_dates", "hidden_space_ids", "hidden_book_ids", "pinned_book_ids"}
		if !reflect.DeepEqual(invalid, want) {
			t.Fatalf("invalid = %v, want %v", invalid, want)
		}
	})

	t.Run("public portfolio hides excluded spaces/books before dedup and respects privacy flags", func(t *testing.T) {
		hiddenSpace := uuid.New()
		publicSpace := uuid.New()
		duneHidden := uuid.New()
		dunePublic := uuid.New()
		secretBook := uuid.New()
		pinnedBook := uuid.New()
		readingBook := uuid.New()
		t1 := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
		t2 := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)

		rows := []trackedBookRow{
			{
				SpaceID: hiddenSpace, BookID: duneHidden, Title: "Dune", Author: "Frank Herbert",
				NormTitle: "dune", NormAuthor: "frank herbert", EditionLabel: "Hidden Hardcover",
				Pages: intPtr(688), TotalChapters: 12, CompletedChapters: 12, LastReadAt: &t2, Status: "finished",
			},
			{
				SpaceID: publicSpace, BookID: dunePublic, Title: "Dune", Author: "Frank Herbert",
				NormTitle: "dune", NormAuthor: "frank herbert", EditionLabel: "Public Paperback",
				Pages: intPtr(500), TotalChapters: 10, CompletedChapters: 10, LastReadAt: &t1, Status: "finished",
			},
			{
				SpaceID: publicSpace, BookID: secretBook, Title: "Guilty Pleasure", Author: "Anon",
				NormTitle: "guilty pleasure", NormAuthor: "anon", EditionLabel: "Ebook",
				Pages: intPtr(200), TotalChapters: 5, CompletedChapters: 5, LastReadAt: &t2, Status: "finished",
			},
			{
				SpaceID: publicSpace, BookID: pinnedBook, Title: "Beloved Classic", Author: "Author",
				NormTitle: "beloved classic", NormAuthor: "author", EditionLabel: "Deluxe",
				Pages: intPtr(300), TotalChapters: 8, CompletedChapters: 8, LastReadAt: &t1, Status: "finished",
			},
			{
				SpaceID: publicSpace, BookID: readingBook, Title: "Currently Reading Book", Author: "Writer",
				NormTitle: "currently reading book", NormAuthor: "writer", EditionLabel: "Paperback",
				Pages: intPtr(400), TotalChapters: 10, CompletedChapters: 3, LastReadAt: &t2, Status: "reading",
			},
		}

		prefs := portfolioPrefs{
			spaces: []PortfolioSpace{
				{SpaceID: hiddenSpace, Name: "Private Club", Hidden: true},
				{SpaceID: publicSpace, Name: "Public Club", Hidden: false},
			},
			hiddenSpaceIDs: []uuid.UUID{hiddenSpace},
			hiddenBookIDs:  []uuid.UUID{secretBook},
			pinnedBookIDs:  []uuid.UUID{pinnedBook},
			hiddenSpaces:   map[uuid.UUID]bool{hiddenSpace: true},
			hiddenBooks:    map[uuid.UUID]bool{secretBook: true},
			pinnedOrder:    map[uuid.UUID]int{pinnedBook: 0},
		}

		profile := profileRow{
			DisplayName:          "Ada",
			PortfolioPublic:      true,
			PortfolioVersion:     3,
			CustomDisplayName:    true,
			ShowCurrentlyReading: false,
			ShowStats:            true,
			ShowDates:            false,
		}

		owner := buildPortfolioWithPrefs(profile, rows, prefs, true)
		if owner.Version != "3" || len(owner.Spaces) != 2 || len(owner.CurrentlyReading) != 1 {
			t.Fatalf("unexpected owner portfolio: %+v", owner)
		}
		if owner.FinishedBooks[0].BookID != pinnedBook || !owner.FinishedBooks[0].Pinned || owner.FinishedBooks[0].SpaceID == nil || *owner.FinishedBooks[0].SpaceID != publicSpace {
			t.Fatalf("expected pinned book first with space_id on owner view: %+v", owner.FinishedBooks)
		}

		pub := buildPortfolioWithPrefs(profile, rows, prefs, false)
		rawPub, err := json.Marshal(pub)
		if err != nil {
			t.Fatal(err)
		}
		for _, forbidden := range []string{`"space_id"`, `"spaces"`, `"hidden_space_ids"`, `"hidden_book_ids"`, `"pinned_book_ids"`, `"custom_display_name"`, `"version"`, `"finished_at"`, `"last_read_at"`, "Guilty Pleasure", "Hidden Hardcover"} {
			if strings.Contains(string(rawPub), forbidden) {
				t.Fatalf("public portfolio leaked %s: %s", forbidden, rawPub)
			}
		}
		if len(pub.FinishedBooks) != 2 || pub.FinishedBooks[0].BookID != pinnedBook || pub.FinishedBooks[1].BookID != dunePublic {
			t.Fatalf("unexpected public finished books: %+v", pub.FinishedBooks)
		}
		if len(pub.CurrentlyReading) != 0 || pub.Stats.CurrentlyReading != 0 {
			t.Fatalf("expected currently reading suppressed publicly: %+v", pub)
		}
		if pub.Stats.BooksFinished != 2 || pub.Stats.PagesRead != 800 || pub.Stats.ChaptersRead != 21 {
			t.Fatalf("expected public stats to exclude hidden space/book (500+300=800, 10+8+3=21): %+v", pub.Stats)
		}

		// With show_stats = false, stats are zeroed publicly.
		profile.ShowStats = false
		profile.ShowCurrentlyReading = true
		profile.ShowDates = true
		pubNoStats := buildPortfolioWithPrefs(profile, rows, prefs, false)
		if pubNoStats.Stats != (PortfolioStats{}) {
			t.Fatalf("expected zeroed stats when show_stats=false, got %+v", pubNoStats.Stats)
		}
		if len(pubNoStats.CurrentlyReading) != 1 || pubNoStats.FinishedBooks[0].FinishedAt == nil {
			t.Fatalf("expected reading list and dates when enabled: %+v", pubNoStats)
		}
	})
}

func TestPortfolioControlsIntegration(t *testing.T) {
	database := testIntegrationDB(t)
	ctx := t.Context()

	pubSpace, privSpace := uuid.New(), uuid.New()
	bookPub, bookPriv, bookPin, bookReading := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	edPub, edPriv, edPin, edReading := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	chPub, chPriv, chPin, chReading := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	t1 := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)

	tx, err := database.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO shelf.profiles (id, display_name, avatar_url) VALUES ('ada', 'Ada Reader', 'https://lh3.googleusercontent.com/ada')`, nil},
		{`INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Public Club', 'ada'), ($2, 'Secret Club', 'ada')`, []any{pubSpace, privSpace}},
		{`INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress)
			VALUES ($1, 'ada', true, true, true, true, true, true), ($2, 'ada', true, true, true, true, true, true)`, []any{pubSpace, privSpace}},
		{`INSERT INTO shelf.books (id, space_id, title, author, norm_title, norm_author, created_by)
			VALUES ($1, $5, 'Public Book', 'A', 'public book', 'a', 'ada'),
			       ($2, $6, 'Private Space Book', 'B', 'private space book', 'b', 'ada'),
			       ($3, $5, 'Pinned Favorite', 'C', 'pinned favorite', 'c', 'ada'),
			       ($4, $5, 'Active Book', 'D', 'active book', 'd', 'ada')`,
			[]any{bookPub, bookPriv, bookPin, bookReading, pubSpace, privSpace}},
		{`INSERT INTO shelf.editions (id, space_id, book_id, label, pages, toc_source)
			VALUES ($1, $5, $7, 'Ed1', 200, 'manual'),
			       ($2, $6, $8, 'Ed2', 300, 'manual'),
			       ($3, $5, $9, 'Ed3', 400, 'manual'),
			       ($4, $5, $10, 'Ed4', 250, 'manual')`,
			[]any{edPub, edPriv, edPin, edReading, pubSpace, privSpace, bookPub, bookPriv, bookPin, bookReading}},
		{`INSERT INTO shelf.chapters (id, edition_id, title, position)
			VALUES ($1, $5, 'Ch 1', 0), ($2, $6, 'Ch 1', 0), ($3, $7, 'Ch 1', 0), ($4, $8, 'Ch 1', 0)`,
			[]any{chPub, chPriv, chPin, chReading, edPub, edPriv, edPin, edReading}},
		{`INSERT INTO shelf.tracking (space_id, user_id, book_id, edition_id, status, updated_at)
			VALUES ($1, 'ada', $3, $7, 'finished', $11),
			       ($2, 'ada', $4, $8, 'finished', $12),
			       ($1, 'ada', $5, $9, 'finished', $11),
			       ($1, 'ada', $6, $10, 'reading', $12)`,
			[]any{pubSpace, privSpace, bookPub, bookPriv, bookPin, bookReading, edPub, edPriv, edPin, edReading, t1, t2}},
	} {
		if _, err := tx.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			_ = tx.Rollback(ctx)
			t.Fatalf("seed failed: %v", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	protectedMux := http.NewServeMux()
	router := policy.Router{Mux: protectedMux, DB: database, Subject: auth.Subject}
	Register(router, database)
	protectedHandler := auth.Authenticate(staticVerifier{}, protectedMux)

	publicMux := http.NewServeMux()
	RegisterPublic(publicMux, database)

	callProtected := func(method, path, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer ada")
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		protectedHandler.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: status=%d want=%d body=%s", method, path, w.Code, want, w.Body.String())
		}
		return w
	}
	callPublic := func(path string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		publicMux.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("GET %s: status=%d want=%d body=%s", path, w.Code, want, w.Body.String())
		}
		return w
	}
	decode := func(w *httptest.ResponseRecorder) Portfolio {
		t.Helper()
		var p Portfolio
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}

	// Upload custom avatar and rename display_name.
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	p := decode(callProtected("PATCH", "/api/v1/me/portfolio", fmt.Sprintf(
		`{"display_name":"Custom Ada","avatar_jpeg":%q,"portfolio_public":true,"version":"1"}`,
		base64.StdEncoding.EncodeToString(photo.Bytes()),
	), 200))
	if p.Version != "2" || p.CustomDisplayName == nil || !*p.CustomDisplayName || p.AvatarURL == nil || !strings.HasPrefix(*p.AvatarURL, avatarPath) {
		t.Fatalf("unexpected after identity patch: %+v", p)
	}

	// Immutable cache header on UUID avatar.
	av := callPublic(*p.AvatarURL, 200)
	if cc := av.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
		t.Fatalf("avatar Cache-Control = %q, want public, max-age=31536000, immutable", cc)
	}

	// Stale version rejected with 409 stale_version.
	stale := callProtected("PATCH", "/api/v1/me/portfolio", `{"version":"1","bio":"stale"}`, 409)
	if !strings.Contains(stale.Body.String(), `"code":"stale_version"`) {
		t.Fatalf("expected stale_version, got %s", stale.Body.String())
	}

	// Clear custom photo + reset custom_display_name using matching version.
	oldAvatar := *p.AvatarURL
	p = decode(callProtected("PATCH", "/api/v1/me/portfolio", `{"version":"2","avatar_jpeg":null,"display_name":null}`, 200))
	if p.Version != "3" || p.AvatarURL != nil || p.CustomDisplayName == nil || *p.CustomDisplayName {
		t.Fatalf("expected cleared custom identity, got %+v", p)
	}
	callPublic(oldAvatar, 404)

	// Hide privSpace, hide bookPub, pin bookPin, enable currently reading, hide dates.
	p = decode(callProtected("PATCH", "/api/v1/me/portfolio", fmt.Sprintf(
		`{"hidden_space_ids":[%q],"hidden_book_ids":[%q],"pinned_book_ids":[%q],"show_currently_reading":true,"show_dates":false}`,
		privSpace, bookPub, bookPin,
	), 200))
	if p.Version != "4" || len(p.Spaces) != 2 || len(p.HiddenSpaceIDs) != 1 || len(p.HiddenBookIDs) != 1 || len(p.PinnedBookIDs) != 1 {
		t.Fatalf("unexpected curated owner portfolio: %+v", p)
	}
	if p.FinishedBooks[0].BookID != bookPin || !p.FinishedBooks[0].Pinned || p.FinishedBooks[0].SpaceID == nil {
		t.Fatalf("expected pinned book with space_id first on owner view: %+v", p.FinishedBooks)
	}

	// Public view respects all filters and privacy flags without leaking space_id.
	pub := decode(callPublic("/api/v1/portfolios/"+*p.Handle, 200))
	if len(pub.FinishedBooks) != 1 || pub.FinishedBooks[0].BookID != bookPin || !pub.FinishedBooks[0].Pinned || pub.FinishedBooks[0].SpaceID != nil || pub.FinishedBooks[0].FinishedAt != nil {
		t.Fatalf("unexpected public finished books: %+v", pub.FinishedBooks)
	}
	if len(pub.CurrentlyReading) != 1 || pub.CurrentlyReading[0].BookID != bookReading || pub.CurrentlyReading[0].LastReadAt != nil {
		t.Fatalf("unexpected public currently reading: %+v", pub.CurrentlyReading)
	}
	if pub.Stats.BooksFinished != 1 || pub.Stats.PagesRead != 400 || pub.Stats.CurrentlyReading != 1 {
		t.Fatalf("unexpected public stats: %+v", pub.Stats)
	}

	// Reject hiding a space the user does not belong to.
	callProtected("PATCH", "/api/v1/me/portfolio", fmt.Sprintf(`{"hidden_space_ids":[%q]}`, uuid.New()), 422)
}
