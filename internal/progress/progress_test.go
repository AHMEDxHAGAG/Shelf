package progress

import (
	"context"
	"encoding/json"
	"fmt"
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

func strPtr(s string) *string { return &s }
func intPtr(n int) *int       { return &n }

func TestPercent(t *testing.T) {
	if got := percent(0, 0); got != nil {
		t.Fatalf("percent(0, 0) = %v, want nil", *got)
	}
	for _, tc := range []struct {
		done, total, want int
	}{
		{0, 5, 0},
		{1, 3, 33},
		{2, 3, 66},
		{3, 3, 100},
	} {
		got := percent(tc.done, tc.total)
		if got == nil || *got != tc.want {
			t.Fatalf("percent(%d, %d) = %v, want %d", tc.done, tc.total, got, tc.want)
		}
	}
}

func TestReaderPercent(t *testing.T) {
	// Zero-chapter edition without page count stays nil.
	if got := readerPercent(StatusWantToRead, 0, 0, nil, nil, nil, nil); got != nil {
		t.Fatalf("got %v, want nil", *got)
	}
	// Zero-chapter edition with pages > 0: nil when want_to_read & no page.
	if got := readerPercent(StatusWantToRead, 0, 0, nil, intPtr(300), nil, nil); got != nil {
		t.Fatalf("got %v, want nil", *got)
	}
	// Zero-chapter edition with page saved computes floor percent.
	for _, tc := range []struct {
		page, pages, want int
	}{
		{1, 300, 0},
		{150, 300, 50},
		{300, 300, 100},
		{350, 300, 100},
	} {
		got := readerPercent(StatusReading, 0, 0, intPtr(tc.page), intPtr(tc.pages), nil, nil)
		if got == nil || *got != tc.want {
			t.Fatalf("readerPercent(page=%d, pages=%d) = %v, want %d", tc.page, tc.pages, got, tc.want)
		}
	}
	// Zero-chapter edition with pages > 0 and finished status returns 100.
	if got := readerPercent(StatusFinished, 0, 0, nil, intPtr(300), nil, nil); got == nil || *got != 100 {
		t.Fatalf("finished 0-chapter percent = %v, want 100", got)
	}
	// Chaptered edition with chapter page range interpolates smoothly and caps at 99 until finished.
	for _, tc := range []struct {
		done, total, page, start, end, want int
	}{
		{0, 3, 1, 1, 100, 0},
		{0, 3, 50, 1, 100, 16},
		{1, 3, 150, 101, 200, 49},
		{2, 3, 300, 201, 300, 99},
	} {
		got := readerPercent(StatusReading, tc.done, tc.total, intPtr(tc.page), intPtr(300), intPtr(tc.start), intPtr(tc.end))
		if got == nil || *got != tc.want {
			t.Fatalf("smooth percent(%+v) = %v, want %d", tc, got, tc.want)
		}
	}
}

func TestParsePositionInput(t *testing.T) {
	chapterID := uuid.New()
	chapterStr := chapterID.String()

	tests := []struct {
		name       string
		input      positionInput
		wantFields []string
		wantMode   positionMode
		wantCh     uuid.UUID
		wantVer    int64
		wantEdVer  int64
	}{
		{
			name: "current with zero tracking version",
			input: positionInput{
				Mode:           "current",
				ChapterID:      &chapterStr,
				Version:        "0",
				EditionVersion: "1",
			},
			wantMode:  positionCurrent,
			wantCh:    chapterID,
			wantVer:   0,
			wantEdVer: 1,
		},
		{
			name: "current with positive versions",
			input: positionInput{
				Mode:           "current",
				ChapterID:      &chapterStr,
				Version:        "12",
				EditionVersion: "4",
			},
			wantMode:  positionCurrent,
			wantCh:    chapterID,
			wantVer:   12,
			wantEdVer: 4,
		},
		{
			name: "finished without chapter_id",
			input: positionInput{
				Mode:           "finished",
				ChapterID:      nil,
				Version:        "0",
				EditionVersion: "1",
			},
			wantMode:  positionFinished,
			wantVer:   0,
			wantEdVer: 1,
		},
		{
			name: "reset without chapter_id",
			input: positionInput{
				Mode:           "reset",
				ChapterID:      nil,
				Version:        "3",
				EditionVersion: "2",
			},
			wantMode:  positionReset,
			wantVer:   3,
			wantEdVer: 2,
		},
		{
			name: "page without chapter_id and version 0 for zero-chapter editions",
			input: positionInput{
				Mode:           "page",
				ChapterID:      nil,
				Page:           intPtr(42),
				Version:        "0",
				EditionVersion: "1",
			},
			wantMode:  positionPage,
			wantVer:   0,
			wantEdVer: 1,
		},
		{
			name: "current missing chapter_id",
			input: positionInput{
				Mode:           "current",
				ChapterID:      nil,
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "current invalid chapter_id",
			input: positionInput{
				Mode:           "current",
				ChapterID:      strPtr("not-a-uuid"),
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "current non-canonical 32-char hex uuid rejected",
			input: positionInput{
				Mode:           "current",
				ChapterID:      strPtr(strings.ReplaceAll(chapterStr, "-", "")),
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "finished rejects chapter_id",
			input: positionInput{
				Mode:           "finished",
				ChapterID:      &chapterStr,
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "reset rejects chapter_id",
			input: positionInput{
				Mode:           "reset",
				ChapterID:      &chapterStr,
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "reset rejects empty string chapter_id",
			input: positionInput{
				Mode:           "reset",
				ChapterID:      strPtr(""),
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"chapter_id"},
		},
		{
			name: "invalid mode",
			input: positionInput{
				Mode:           "jump",
				ChapterID:      nil,
				Version:        "1",
				EditionVersion: "1",
			},
			wantFields: []string{"mode"},
		},
		{
			name: "zero edition_version rejected",
			input: positionInput{
				Mode:           "finished",
				Version:        "0",
				EditionVersion: "0",
			},
			wantFields: []string{"edition_version"},
		},
		{
			name: "leading zero tracking version rejected",
			input: positionInput{
				Mode:           "finished",
				Version:        "01",
				EditionVersion: "1",
			},
			wantFields: []string{"version"},
		},
		{
			name: "multiple invalid fields",
			input: positionInput{
				Mode:           "unknown",
				ChapterID:      strPtr("bad"),
				Version:        "-1",
				EditionVersion: "0",
			},
			wantFields: []string{"mode", "chapter_id", "version", "edition_version"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, fields := parsePositionInput(tc.input)
			if !reflect.DeepEqual(fields, tc.wantFields) {
				t.Fatalf("fields = %v, want %v", fields, tc.wantFields)
			}
			if len(tc.wantFields) == 0 {
				if got.mode != tc.wantMode || got.chapterID != tc.wantCh || got.version != tc.wantVer || got.editionVersion != tc.wantEdVer {
					t.Fatalf("parsed = %+v, want mode=%q ch=%s ver=%d edVer=%d",
						got, tc.wantMode, tc.wantCh, tc.wantVer, tc.wantEdVer)
				}
			}
		})
	}
}

func TestSetPositionHTTPValidation(t *testing.T) {
	mux := http.NewServeMux()
	Register(mux, nil)

	spaceID := uuid.NewString()
	bookID := uuid.NewString()
	editionID := uuid.NewString()
	chapterID := uuid.NewString()
	validPath := "/api/v1/spaces/" + spaceID + "/books/" + bookID + "/editions/" + editionID + "/progress/position"

	send := func(path, contentType, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, path, strings.NewReader(body))
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}

	type errorEnvelope struct {
		Error struct {
			Code    string `json:"code"`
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

	t.Run("malformed editionId in path", func(t *testing.T) {
		badPath := "/api/v1/spaces/" + spaceID + "/books/" + bookID + "/editions/not-a-uuid/progress/position"
		w := send(badPath, "application/json", `{"mode":"reset","version":"1","edition_version":"1"}`)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400: %s", w.Code, w.Body)
		}
		if got := decodeErr(t, w).Error.Code; got != "malformed" {
			t.Fatalf("code = %q, want malformed", got)
		}
	})

	t.Run("unsupported media type", func(t *testing.T) {
		w := send(validPath, "text/plain", `{"mode":"reset","version":"1","edition_version":"1"}`)
		if w.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("status = %d, want 415: %s", w.Code, w.Body)
		}
		if got := decodeErr(t, w).Error.Code; got != "unsupported_media" {
			t.Fatalf("code = %q, want unsupported_media", got)
		}
	})

	t.Run("unknown json field rejected", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"reset","version":"1","edition_version":"1","extra":true}`)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400: %s", w.Code, w.Body)
		}
		if got := decodeErr(t, w).Error.Code; got != "malformed" {
			t.Fatalf("code = %q, want malformed", got)
		}
	})

	t.Run("current with null chapter_id returns 422", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"current","chapter_id":null,"version":"1","edition_version":"1"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"chapter_id"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("current with omitted chapter_id returns 422", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"current","version":"1","edition_version":"1"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"chapter_id"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("finished with non-null chapter_id returns 422", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"finished","chapter_id":"`+chapterID+`","version":"1","edition_version":"1"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"chapter_id"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("reset with non-null chapter_id returns 422", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"reset","chapter_id":"`+chapterID+`","version":"1","edition_version":"1"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"chapter_id"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})

	t.Run("zero edition_version returns 422", func(t *testing.T) {
		w := send(validPath, "application/json", `{"mode":"current","chapter_id":"`+chapterID+`","version":"0","edition_version":"0"}`)
		if w.Code != http.StatusUnprocessableEntity {
			t.Fatalf("status = %d, want 422: %s", w.Code, w.Body)
		}
		env := decodeErr(t, w)
		if env.Error.Code != "invalid_input" || !reflect.DeepEqual(env.Error.Details.Fields, []string{"edition_version"}) {
			t.Fatalf("unexpected error %+v", env.Error)
		}
	})
}

func TestReaderAndMineJSONSerialization(t *testing.T) {
	editionID := uuid.New()
	chapterID := uuid.New()

	t.Run("reader omits current chapter fields when nil", func(t *testing.T) {
		r := Reader{
			UserID:    "user-1",
			EditionID: editionID,
			Done:      3,
			Total:     3,
			Percent:   intPtr(100),
		}
		raw, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		for _, omitted := range []string{"current_chapter_id", "current_chapter_title", "current_chapter_position"} {
			if _, exists := m[omitted]; exists {
				t.Fatalf("expected %q to be omitted when nil, got JSON: %s", omitted, raw)
			}
		}
		if len(m) != 5 {
			t.Fatalf("expected 5 keys, got %d: %s", len(m), raw)
		}
	})

	t.Run("reader serializes zero current_chapter_position without omitting", func(t *testing.T) {
		r := Reader{
			UserID:                 "user-1",
			EditionID:              editionID,
			Done:                   0,
			Total:                  5,
			Percent:                intPtr(0),
			CurrentChapterID:       &chapterID,
			CurrentChapterTitle:    strPtr("Prologue"),
			CurrentChapterPosition: intPtr(0),
		}
		raw, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		if m["current_chapter_id"] != chapterID.String() {
			t.Fatalf("current_chapter_id = %v, want %s", m["current_chapter_id"], chapterID)
		}
		if m["current_chapter_title"] != "Prologue" {
			t.Fatalf("current_chapter_title = %v, want Prologue", m["current_chapter_title"])
		}
		pos, ok := m["current_chapter_position"].(float64)
		if !ok || pos != 0 {
			t.Fatalf("current_chapter_position = %v (ok=%v), want 0", m["current_chapter_position"], ok)
		}

		var roundTrip Reader
		if err := json.Unmarshal(raw, &roundTrip); err != nil {
			t.Fatal(err)
		}
		if roundTrip.CurrentChapterID == nil || *roundTrip.CurrentChapterID != chapterID ||
			roundTrip.CurrentChapterTitle == nil || *roundTrip.CurrentChapterTitle != "Prologue" ||
			roundTrip.CurrentChapterPosition == nil || *roundTrip.CurrentChapterPosition != 0 {
			t.Fatalf("round-trip mismatch: %+v", roundTrip)
		}
	})

	t.Run("mine embeds current chapter fields at top level", func(t *testing.T) {
		checkedID := uuid.New()
		mine := Mine{
			Reader: Reader{
				UserID:                 "user-1",
				EditionID:              editionID,
				Done:                   1,
				Total:                  4,
				Percent:                intPtr(25),
				CurrentChapterID:       &chapterID,
				CurrentChapterTitle:    strPtr("Chapter 2"),
				CurrentChapterPosition: intPtr(1),
			},
			Version: "2",
			Checked: []uuid.UUID{checkedID},
		}
		raw, err := json.Marshal(mine)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		if m["current_chapter_id"] != chapterID.String() ||
			m["current_chapter_title"] != "Chapter 2" ||
			m["current_chapter_position"] != float64(1) ||
			m["version"] != "2" {
			t.Fatalf("unexpected Mine JSON: %s", raw)
		}

		// When finished (nil pointers), fields are omitted from Mine as well.
		finished := Mine{
			Reader: Reader{
				UserID:    "user-1",
				EditionID: editionID,
				Done:      4,
				Total:     4,
				Percent:   intPtr(100),
			},
			Version: "3",
			Checked: []uuid.UUID{checkedID},
		}
		rawFinished, err := json.Marshal(finished)
		if err != nil {
			t.Fatal(err)
		}
		var mf map[string]any
		if err := json.Unmarshal(rawFinished, &mf); err != nil {
			t.Fatal(err)
		}
		for _, omitted := range []string{"current_chapter_id", "current_chapter_title", "current_chapter_position"} {
			if _, exists := mf[omitted]; exists {
				t.Fatalf("expected %q to be omitted on finished Mine, got JSON: %s", omitted, rawFinished)
			}
		}
	})
}

type fakeRow struct {
	err  error
	scan func(dest ...any) error
}

func (f fakeRow) Scan(dest ...any) error {
	if f.err != nil {
		return f.err
	}
	return f.scan(dest...)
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
	row  pgx.Row
	sql  string
}

func (q *fakeQueryer) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, nil
}
func (q *fakeQueryer) Query(_ context.Context, sql string, _ ...any) (pgx.Rows, error) {
	q.sql = sql
	return q.rows, nil
}
func (q *fakeQueryer) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	q.sql = sql
	return q.row
}

func TestListReadersForBooksScansCurrentChapter(t *testing.T) {
	spaceID := uuid.New()
	bookID := uuid.New()
	edID := uuid.New()
	chID := uuid.New()

	q := &fakeQueryer{
		rows: &fakeRows{
			items: []func(dest ...any) error{
				func(dest ...any) error {
					*(dest[0].(*uuid.UUID)) = bookID
					*(dest[1].(*string)) = "alice"
					*(dest[2].(*uuid.UUID)) = edID
					*(dest[3].(*ReadingStatus)) = StatusReading
					*(dest[4].(*int)) = 1
					*(dest[5].(*int)) = 3
					*(dest[6].(**uuid.UUID)) = &chID
					*(dest[7].(**string)) = strPtr("Chapter 2")
					*(dest[8].(**int)) = intPtr(1)
					*(dest[9].(**int)) = nil
					*(dest[10].(**int)) = intPtr(300)
					*(dest[11].(**int)) = nil
					*(dest[12].(**int)) = nil
					return nil
				},
				func(dest ...any) error {
					*(dest[0].(*uuid.UUID)) = bookID
					*(dest[1].(*string)) = "bob"
					*(dest[2].(*uuid.UUID)) = edID
					*(dest[3].(*ReadingStatus)) = StatusFinished
					*(dest[4].(*int)) = 3
					*(dest[5].(*int)) = 3
					*(dest[6].(**uuid.UUID)) = nil
					*(dest[7].(**string)) = nil
					*(dest[8].(**int)) = nil
					*(dest[9].(**int)) = nil
					*(dest[10].(**int)) = intPtr(300)
					*(dest[11].(**int)) = nil
					*(dest[12].(**int)) = nil
					return nil
				},
			},
		},
	}

	got, err := ListReadersForBooks(context.Background(), q, spaceID, []uuid.UUID{bookID})
	if err != nil {
		t.Fatalf("ListReadersForBooks error: %v", err)
	}
	if !strings.Contains(q.sql, "LEFT JOIN LATERAL") {
		t.Fatalf("expected LEFT JOIN LATERAL in query: %s", q.sql)
	}
	readers := got[bookID]
	if len(readers) != 2 {
		t.Fatalf("got %d readers, want 2", len(readers))
	}
	alice, bob := readers[0], readers[1]
	if alice.UserID != "alice" || alice.Done != 1 || alice.Total != 3 || alice.Percent == nil || *alice.Percent != 33 {
		t.Fatalf("unexpected alice progress: %+v", alice)
	}
	if alice.CurrentChapterID == nil || *alice.CurrentChapterID != chID ||
		alice.CurrentChapterTitle == nil || *alice.CurrentChapterTitle != "Chapter 2" ||
		alice.CurrentChapterPosition == nil || *alice.CurrentChapterPosition != 1 {
		t.Fatalf("unexpected alice current chapter: %+v", alice)
	}
	if bob.UserID != "bob" || bob.Done != 3 || bob.Total != 3 || bob.Percent == nil || *bob.Percent != 100 {
		t.Fatalf("unexpected bob progress: %+v", bob)
	}
	if bob.CurrentChapterID != nil || bob.CurrentChapterTitle != nil || bob.CurrentChapterPosition != nil {
		t.Fatalf("expected finished reader bob to have nil current chapter fields, got %+v", bob)
	}
}

func TestGetMineScansCurrentChapter(t *testing.T) {
	spaceID := uuid.New()
	bookID := uuid.New()
	edID := uuid.New()
	ch1 := uuid.New()
	ch2 := uuid.New()

	t.Run("no tracking row returns nil", func(t *testing.T) {
		q := &fakeQueryer{row: fakeRow{err: pgx.ErrNoRows}}
		mine, err := getMine(context.Background(), q, spaceID, bookID, "alice")
		if err != nil || mine != nil {
			t.Fatalf("getMine = (%+v, %v), want (nil, nil)", mine, err)
		}
	})

	t.Run("active reader populates current chapter", func(t *testing.T) {
		q := &fakeQueryer{
			row: fakeRow{
				scan: func(dest ...any) error {
					*(dest[0].(*uuid.UUID)) = edID
					*(dest[1].(*ReadingStatus)) = StatusReading
					*(dest[2].(*string)) = "4"
					*(dest[3].(*int)) = 3
					*(dest[4].(*[]uuid.UUID)) = []uuid.UUID{ch1}
					*(dest[5].(**uuid.UUID)) = &ch2
					*(dest[6].(**string)) = strPtr("Second Chapter")
					*(dest[7].(**int)) = intPtr(1)
					*(dest[8].(**int)) = nil
					*(dest[9].(**int)) = intPtr(300)
					*(dest[10].(**int)) = nil
					*(dest[11].(**int)) = nil
					return nil
				},
			},
		}
		mine, err := getMine(context.Background(), q, spaceID, bookID, "alice")
		if err != nil || mine == nil {
			t.Fatalf("getMine = (%+v, %v), want non-nil Mine", mine, err)
		}
		if mine.Done != 1 || mine.Total != 3 || mine.Percent == nil || *mine.Percent != 33 || mine.Version != "4" {
			t.Fatalf("unexpected mine stats: %+v", mine)
		}
		if mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch2 ||
			mine.CurrentChapterTitle == nil || *mine.CurrentChapterTitle != "Second Chapter" ||
			mine.CurrentChapterPosition == nil || *mine.CurrentChapterPosition != 1 {
			t.Fatalf("unexpected mine current chapter: %+v", mine)
		}
	})
}

type staticVerifier struct{}

func (staticVerifier) Verify(_ context.Context, token string) (string, error) {
	return token, nil
}

func testIntegrationDB(t *testing.T) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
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
	up, err := migrations.Migrations.ReadFile("migrations/0001_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	presenceDown, err := migrations.Migrations.ReadFile("migrations/0018_live_library_presence.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	activityDown, err := migrations.Migrations.ReadFile("migrations/0014_activity.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	rolesDown, err := migrations.Migrations.ReadFile("migrations/0037_space_roles_and_moderation.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := database.Exec(ctx, string(rolesDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(presenceDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(activityDown)); err != nil {
			t.Error(err)
		}
		if _, err := database.Exec(ctx, string(down)); err != nil {
			t.Error(err)
		}
	})
	portfolioMigration, err := migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(portfolioMigration)); err != nil {
		t.Fatal(err)
	}
	pageMigration, err := migrations.Migrations.ReadFile("migrations/0004_reading_page.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(pageMigration)); err != nil {
		t.Fatal(err)
	}
	statusMigration, err := migrations.Migrations.ReadFile("migrations/0008_reading_status.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(statusMigration)); err != nil {
		t.Fatal(err)
	}
	pageTrackingMigration, err := migrations.Migrations.ReadFile("migrations/0009_page_tracking.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(pageTrackingMigration)); err != nil {
		t.Fatal(err)
	}
	activityMigration, err := migrations.Migrations.ReadFile("migrations/0014_activity.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(activityMigration)); err != nil {
		t.Fatal(err)
	}
	presenceMigration, err := migrations.Migrations.ReadFile("migrations/0018_live_library_presence.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(presenceMigration)); err != nil {
		t.Fatal(err)
	}
	rolesMigration, err := migrations.Migrations.ReadFile("migrations/0037_space_roles_and_moderation.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(rolesMigration)); err != nil {
		t.Fatal(err)
	}
	return database
}

func TestSetPositionAndCurrentChapterIntegration(t *testing.T) {
	database := testIntegrationDB(t)
	ctx := t.Context()

	spaceID := uuid.New()
	bookID := uuid.New()
	edID := uuid.New()
	emptyEdID := uuid.New()
	ch1, ch2, ch3, retiredCh := uuid.New(), uuid.New(), uuid.New(), uuid.New()

	tx, err := database.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO shelf.profiles (id, display_name) VALUES ('alice', 'Alice'), ('bob', 'Bob'), ('viewer', 'Viewer')`, nil},
		{`INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Club', 'alice')`, []any{spaceID}},
		{`INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress)
			VALUES ($1, 'alice', true, true, true, true, true, true),
			       ($1, 'bob', false, false, false, false, false, true),
			       ($1, 'viewer', false, false, false, false, false, false)`, []any{spaceID}},
		{`INSERT INTO shelf.books (id, space_id, title, author, norm_title, norm_author, created_by)
			VALUES ($1, $2, 'Dune', 'Frank Herbert', 'dune', 'frank herbert', 'alice')`, []any{bookID, spaceID}},
		{`INSERT INTO shelf.editions (id, space_id, book_id, label, toc_source)
			VALUES ($1, $2, $3, 'Hardcover', 'manual'), ($4, $2, $3, 'Empty', 'manual')`, []any{edID, spaceID, bookID, emptyEdID}},
		{`INSERT INTO shelf.chapters (id, edition_id, title, position, retired_at)
			VALUES ($1, $5, 'Prologue', 0, now()),
			       ($2, $5, 'Chapter 1', 0, NULL),
			       ($3, $5, 'Chapter 2', 1, NULL),
			       ($4, $5, 'Chapter 3', 2, NULL)`, []any{retiredCh, ch1, ch2, ch3, edID}},
	} {
		if _, err := tx.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			_ = tx.Rollback(ctx)
			t.Fatalf("seed failed (%s): %v", stmt.sql, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	Register(router, database)
	handler := auth.Authenticate(staticVerifier{}, mux)

	posURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/progress/position", spaceID, bookID, edID)
	emptyPosURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/progress/position", spaceID, bookID, emptyEdID)
	progressURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/progress", spaceID, bookID)

	call := func(method, path, user, body string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+user)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != wantStatus {
			t.Fatalf("%s %s as %s: status=%d, want %d; body=%s", method, path, user, w.Code, wantStatus, w.Body.String())
		}
		return w
	}

	spaceRev := func() int64 {
		var rev int64
		if err := database.QueryRow(ctx, "SELECT revision FROM shelf.spaces WHERE id = $1", spaceID).Scan(&rev); err != nil {
			t.Fatal(err)
		}
		return rev
	}

	// Permission enforcement: viewer without can_track_progress gets 403.
	call("PUT", posURL, "viewer", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"0","edition_version":"1"}`, ch2), 403)

	// No tracking row with non-zero version returns 404 unavailable.
	call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"1","edition_version":"1"}`, ch2), 404)

	// Invalid/retired chapter with version "0" returns 404 and does NOT create a tracking row.
	call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"0","edition_version":"1"}`, retiredCh), 404)
	if mine, err := getMine(ctx, database, spaceID, bookID, "alice"); err != nil || mine != nil {
		t.Fatalf("failed 404 created tracking row: %+v, err=%v", mine, err)
	}

	decodeMine := func(w *httptest.ResponseRecorder) Mine {
		t.Helper()
		var out Mine
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	// Atomic start tracking + set current chapter to ch2 (position 1) with version "0".
	revBefore := spaceRev()
	w := call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"0","edition_version":"1"}`, ch2), 200)
	mine := decodeMine(w)
	if mine.Version != "1" || mine.Done != 1 || mine.Total != 3 || mine.Percent == nil || *mine.Percent != 33 ||
		len(mine.Checked) != 1 || mine.Checked[0] != ch1 ||
		mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch2 ||
		mine.CurrentChapterTitle == nil || *mine.CurrentChapterTitle != "Chapter 2" ||
		mine.CurrentChapterPosition == nil || *mine.CurrentChapterPosition != 1 {
		t.Fatalf("unexpected initial setPosition response: %+v", mine)
	}
	if spaceRev() != revBefore+1 {
		t.Fatalf("expected space revision bump after initial setPosition")
	}

	// Verify GET /progress returns identical current chapter metadata in both Readers and Mine.
	w = call("GET", progressURL, "alice", "", 200)
	var prog Progress
	if err := json.Unmarshal(w.Body.Bytes(), &prog); err != nil {
		t.Fatal(err)
	}
	if len(prog.Readers) != 1 || prog.Readers[0].CurrentChapterID == nil || *prog.Readers[0].CurrentChapterID != ch2 ||
		prog.Readers[0].CurrentChapterTitle == nil || *prog.Readers[0].CurrentChapterTitle != "Chapter 2" ||
		prog.Readers[0].CurrentChapterPosition == nil || *prog.Readers[0].CurrentChapterPosition != 1 {
		t.Fatalf("unexpected GET /progress readers: %+v", prog.Readers)
	}

	// Idempotent no-op: repeating the same position does NOT bump tracking version or space revision.
	revBefore = spaceRev()
	w = call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"1","edition_version":"1"}`, ch2), 200)
	mine = decodeMine(w)
	if mine.Version != "1" || spaceRev() != revBefore {
		t.Fatalf("no-op bumped version/revision: mine=%+v rev=%d want=%d", mine, spaceRev(), revBefore)
	}

	// Stale tracking version (0 or 99) -> 409 stale_version with tracking_version discriminator.
	w = call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"0","edition_version":"1"}`, ch1), 409)
	if !strings.Contains(w.Body.String(), "tracking_version") || !strings.Contains(w.Body.String(), `"current_version":"1"`) {
		t.Fatalf("expected tracking_version discriminator and current_version on stale tracking version, got %s", w.Body.String())
	}
	call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"99","edition_version":"1"}`, ch1), 409)

	// Stale edition_version -> 409 stale_version with edition_version discriminator.
	w = call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"1","edition_version":"9"}`, ch1), 409)
	if !strings.Contains(w.Body.String(), "edition_version") || !strings.Contains(w.Body.String(), `"current_version":"1"`) {
		t.Fatalf("expected edition_version discriminator and current_version on stale edition version, got %s", w.Body.String())
	}

	// Wrong edition (user tracks edID, sends request for emptyEdID) -> 409 stale_version with tracking_version discriminator.
	w = call("PUT", emptyPosURL, "alice", `{"mode":"finished","version":"1","edition_version":"1"}`, 409)
	if !strings.Contains(w.Body.String(), "tracking_version") {
		t.Fatalf("expected tracking_version discriminator on wrong edition, got %s", w.Body.String())
	}

	// Seed a historical check on retiredCh to verify reset/current never delete retired chapter checks.
	if _, err := database.Exec(ctx, `INSERT INTO shelf.chapter_checks (space_id, book_id, user_id, edition_id, chapter_id)
		VALUES ($1, $2, 'alice', $3, $4)`, spaceID, bookID, edID, retiredCh); err != nil {
		t.Fatal(err)
	}

	// Jump backward to ch1 (position 0): checks cleared, current_chapter_position == 0 serialized in JSON.
	w = call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"1","edition_version":"1"}`, ch1), 200)
	if !strings.Contains(w.Body.String(), `"current_chapter_position":0`) {
		t.Fatalf("expected current_chapter_position:0 in JSON, got %s", w.Body.String())
	}
	mine = decodeMine(w)
	if mine.Version != "2" || mine.Done != 0 || len(mine.Checked) != 0 ||
		mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch1 ||
		mine.CurrentChapterPosition == nil || *mine.CurrentChapterPosition != 0 {
		t.Fatalf("unexpected backward setPosition result: %+v", mine)
	}

	// Mode finished: all active chapters checked, current chapter fields omitted.
	w = call("PUT", posURL, "alice", `{"mode":"finished","chapter_id":null,"version":"2","edition_version":"1"}`, 200)
	if strings.Contains(w.Body.String(), "current_chapter_") {
		t.Fatalf("expected current_chapter_* omitted when finished, got %s", w.Body.String())
	}
	mine = decodeMine(w)
	if mine.Version != "3" || mine.Done != 3 || mine.Total != 3 || mine.Percent == nil || *mine.Percent != 100 ||
		mine.CurrentChapterID != nil || mine.CurrentChapterTitle != nil || mine.CurrentChapterPosition != nil {
		t.Fatalf("unexpected finished result: %+v", mine)
	}

	// Mode reset: active checks removed, retired chapter check preserved, current chapter is ch1 (position 0).
	w = call("PUT", posURL, "alice", `{"mode":"reset","version":"3","edition_version":"1"}`, 200)
	mine = decodeMine(w)
	if mine.Version != "4" || mine.Done != 0 || len(mine.Checked) != 0 ||
		mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch1 ||
		mine.CurrentChapterPosition == nil || *mine.CurrentChapterPosition != 0 {
		t.Fatalf("unexpected reset result: %+v", mine)
	}
	var retiredCount int
	if err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.chapter_checks WHERE user_id = 'alice' AND chapter_id = $1`, retiredCh).Scan(&retiredCount); err != nil || retiredCount != 1 {
		t.Fatalf("retired chapter check was not preserved: count=%d err=%v", retiredCount, err)
	}

	// Non-contiguous checks (ch1 and ch3 checked, ch2 unchecked): current chapter is ch2 (first active unchecked).
	if _, err := database.Exec(ctx, `INSERT INTO shelf.chapter_checks (space_id, book_id, user_id, edition_id, chapter_id)
		VALUES ($1, $2, 'alice', $3, $4), ($1, $2, 'alice', $3, $5)`, spaceID, bookID, edID, ch1, ch3); err != nil {
		t.Fatal(err)
	}
	readers, err := ListReadersForBooks(ctx, database, spaceID, []uuid.UUID{bookID})
	if err != nil {
		t.Fatal(err)
	}
	if len(readers[bookID]) != 1 || readers[bookID][0].Done != 2 ||
		readers[bookID][0].CurrentChapterID == nil || *readers[bookID][0].CurrentChapterID != ch2 ||
		readers[bookID][0].CurrentChapterPosition == nil || *readers[bookID][0].CurrentChapterPosition != 1 {
		t.Fatalf("expected first unchecked active chapter ch2, got %+v", readers[bookID])
	}

	// Zero-chapter edition: bob starts tracking with mode=finished and version="0" -> nil current chapter, nil percent.
	w = call("PUT", emptyPosURL, "bob", `{"mode":"finished","version":"0","edition_version":"1"}`, 200)
	if strings.Contains(w.Body.String(), "current_chapter_") {
		t.Fatalf("expected current_chapter_* omitted on 0-chapter edition, got %s", w.Body.String())
	}
	bobMine := decodeMine(w)
	if bobMine.Version != "1" || bobMine.Done != 0 || bobMine.Total != 0 || bobMine.Percent != nil ||
		bobMine.CurrentChapterID != nil || bobMine.CurrentChapterTitle != nil || bobMine.CurrentChapterPosition != nil {
		t.Fatalf("unexpected 0-chapter edition mine: %+v", bobMine)
	}

	if _, err := database.Exec(ctx, "UPDATE shelf.editions SET pages = 300 WHERE id = $1", edID); err != nil {
		t.Fatal(err)
	}
	setPage := func(chapter uuid.UUID, page, version string, status int) *httptest.ResponseRecorder {
		t.Helper()
		return call("PUT", posURL, "alice", fmt.Sprintf(
			`{"mode":"page","chapter_id":%q,"page":%s,"version":%q,"edition_version":"1"}`, chapter, page, version,
		), status)
	}
	setPage(ch2, "0", "4", 422)
	setPage(ch2, "301", "4", 422)
	setPage(ch1, "42", "4", 409)

	revBefore = spaceRev()
	mine = decodeMine(setPage(ch2, "42", "4", 200))
	if mine.Version != "5" || mine.CurrentPage == nil || *mine.CurrentPage != 42 ||
		mine.Done != 2 || mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch2 || spaceRev() != revBefore+1 {
		t.Fatalf("unexpected save page response: %+v", mine)
	}
	setPage(ch2, "43", "4", 409)
	mine = decodeMine(setPage(ch2, "42", "5", 200))
	if mine.Version != "5" || spaceRev() != revBefore+1 {
		t.Fatalf("saving the same page bumped versions: %+v", mine)
	}
	w = call("GET", progressURL, "bob", "", 200)
	if err := json.Unmarshal(w.Body.Bytes(), &prog); err != nil {
		t.Fatal(err)
	}
	if len(prog.Readers) != 2 || prog.Readers[0].UserID != "alice" ||
		prog.Readers[0].CurrentPage == nil || *prog.Readers[0].CurrentPage != 42 || prog.Mine.CurrentPage != nil {
		t.Fatalf("unexpected page visibility: %+v", prog)
	}
	mine = decodeMine(setPage(ch2, "null", "5", 200))
	if mine.CurrentPage != nil || mine.Done != 2 || mine.Version != "6" {
		t.Fatalf("clearing the page changed chapter progress: %+v", mine)
	}
	setPage(ch2, "43", "6", 200)
	checkURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/chapters/%s/check", spaceID, bookID, edID, ch2)
	w = call("PUT", checkURL, "alice", `{"checked":true,"version":"7","edition_version":"1"}`, 200)
	mine = decodeMine(w)
	if mine.CurrentPage != nil || mine.Done != 3 || mine.Version != "8" {
		t.Fatalf("finished chapter retained its page: %+v", mine)
	}
	w = call("PUT", checkURL, "alice", `{"checked":false,"version":"8","edition_version":"1"}`, 200)
	if mine := decodeMine(w); mine.CurrentPage != nil || mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch2 {
		t.Fatalf("reopening the chapter recovered an old page: %+v", mine)
	}

	// Clearing an already-null visible page bookmark (even if DB has a hidden stale bookmark) is an idempotent no-op.
	if _, err := database.Exec(ctx, `UPDATE shelf.tracking SET page_chapter_id = $1, current_page = 12
		WHERE space_id = $2 AND book_id = $3 AND user_id = 'alice'`, ch3, spaceID, bookID); err != nil {
		t.Fatal(err)
	}
	revBefore = spaceRev()
	mine = decodeMine(setPage(ch2, "null", "9", 200))
	if mine.Version != "9" || mine.CurrentPage != nil || spaceRev() != revBefore {
		t.Fatalf("clearing already-null visible bookmark bumped versions: mine=%+v rev=%d want=%d", mine, spaceRev(), revBefore)
	}

	// Unchecking an earlier chapter (ch1) while on ch2 with a page bookmark clears (page_chapter_id, current_page).
	mine = decodeMine(setPage(ch2, "55", "9", 200))
	if mine.Version != "10" || mine.CurrentPage == nil || *mine.CurrentPage != 55 {
		t.Fatalf("unexpected page save before unchecking earlier chapter: %+v", mine)
	}
	ch1CheckURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/chapters/%s/check", spaceID, bookID, edID, ch1)
	w = call("PUT", ch1CheckURL, "alice", `{"checked":false,"version":"10","edition_version":"1"}`, 200)
	mine = decodeMine(w)
	if mine.Version != "11" || mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch1 || mine.CurrentPage != nil {
		t.Fatalf("unexpected state after unchecking ch1: %+v", mine)
	}
	w = call("PUT", ch1CheckURL, "alice", `{"checked":true,"version":"11","edition_version":"1"}`, 200)
	mine = decodeMine(w)
	if mine.Version != "12" || mine.CurrentChapterID == nil || *mine.CurrentChapterID != ch2 || mine.CurrentPage != nil {
		t.Fatalf("re-checking ch1 resurrected stale page on ch2: %+v", mine)
	}

	// Explicit reading status updates preserve chapter checks and page bookmark.
	meURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/progress/me", spaceID, bookID)
	call("PUT", meURL, "alice", fmt.Sprintf(`{"edition_id":%q,"version":"12","status":"invalid_status"}`, edID), 422)
	setPage(ch2, "77", "12", 200)
	w = call("PUT", meURL, "alice", fmt.Sprintf(`{"edition_id":%q,"version":"13","status":"paused"}`, edID), 200)
	mine = decodeMine(w)
	if mine.Version != "14" || mine.Status != StatusPaused || mine.Done != 2 || mine.CurrentPage == nil || *mine.CurrentPage != 77 {
		t.Fatalf("setting status=paused lost progress: %+v", mine)
	}
	// Setting the same status on the same edition is an idempotent no-op.
	revBefore = spaceRev()
	w = call("PUT", meURL, "alice", fmt.Sprintf(`{"edition_id":%q,"version":"14","status":"paused"}`, edID), 200)
	mine = decodeMine(w)
	if mine.Version != "14" || mine.Status != StatusPaused || spaceRev() != revBefore {
		t.Fatalf("setting unchanged status bumped version/revision: %+v", mine)
	}
	w = call("PUT", meURL, "alice", fmt.Sprintf(`{"edition_id":%q,"version":"14","status":"dnf"}`, edID), 200)
	mine = decodeMine(w)
	if mine.Version != "15" || mine.Status != StatusDNF || mine.Done != 2 {
		t.Fatalf("setting status=dnf failed: %+v", mine)
	}
	// Reset progress keeps tracking row and resets status to want_to_read.
	w = call("PUT", posURL, "alice", `{"mode":"reset","version":"15","edition_version":"1"}`, 200)
	mine = decodeMine(w)
	if mine.Status != StatusWantToRead || mine.Done != 0 || mine.CurrentPage != nil {
		t.Fatalf("reset progress did not reset status to want_to_read: %+v", mine)
	}
	// Re-check a chapter -> reading; mark finished -> finished.
	w = call("PUT", ch1CheckURL, "alice", fmt.Sprintf(`{"checked":true,"version":%q,"edition_version":"1"}`, mine.Version), 200)
	mine = decodeMine(w)
	if mine.Status != StatusReading || mine.Done != 1 {
		t.Fatalf("checking first chapter did not set status=reading: %+v", mine)
	}
	w = call("PUT", posURL, "alice", fmt.Sprintf(`{"mode":"finished","version":%q,"edition_version":"1"}`, mine.Version), 200)
	mine = decodeMine(w)
	if mine.Status != StatusFinished || mine.Done != 3 {
		t.Fatalf("mode=finished did not set status=finished: %+v", mine)
	}
	// Unchecking one chapter from finished moves status back to reading.
	w = call("PUT", ch1CheckURL, "alice", fmt.Sprintf(`{"checked":false,"version":%q,"edition_version":"1"}`, mine.Version), 200)
	mine = decodeMine(w)
	if mine.Status != StatusReading || mine.Done != 2 {
		t.Fatalf("unchecking chapter from finished did not set status=reading: %+v", mine)
	}

	// DELETE /progress/me removes tracking + chapter checks and removes reader from Reading Circle.
	call("DELETE", fmt.Sprintf("/api/v1/spaces/%s/books/%s/progress/me", spaceID, uuid.New()), "alice", "", 404)
	call("DELETE", meURL, "outsider", "", 404)
	revBefore = spaceRev()
	call("DELETE", meURL, "alice", "", 204)
	if spaceRev() != revBefore+1 {
		t.Fatalf("DELETE /progress/me did not bump space revision: got %d want %d", spaceRev(), revBefore+1)
	}
	var remainingTracking, remainingChecks int
	if err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.tracking WHERE space_id = $1 AND book_id = $2 AND user_id = 'alice'`, spaceID, bookID).Scan(&remainingTracking); err != nil {
		t.Fatal(err)
	}
	if err := database.QueryRow(ctx, `SELECT count(*) FROM shelf.chapter_checks WHERE space_id = $1 AND book_id = $2 AND user_id = 'alice'`, spaceID, bookID).Scan(&remainingChecks); err != nil {
		t.Fatal(err)
	}
	if remainingTracking != 0 || remainingChecks != 0 {
		t.Fatalf("DELETE /progress/me left rows behind: tracking=%d checks=%d", remainingTracking, remainingChecks)
	}
	w = call("GET", progressURL, "alice", "", 200)
	var afterDelete Progress
	if err := json.Unmarshal(w.Body.Bytes(), &afterDelete); err != nil {
		t.Fatal(err)
	}
	if afterDelete.Mine != nil || len(afterDelete.Readers) != 1 || afterDelete.Readers[0].UserID != "bob" || afterDelete.Readers[0].CurrentChapterID != nil {
		t.Fatalf("expected alice removed from Reading Circle leaving only bob, got %+v", afterDelete)
	}
	// Repeating DELETE /progress/me is idempotent 204 without bumping revision.
	revBefore = spaceRev()
	call("DELETE", meURL, "alice", "", 204)
	if spaceRev() != revBefore {
		t.Fatalf("idempotent DELETE /progress/me bumped revision: got %d want %d", spaceRev(), revBefore)
	}
	// After stopping tracking, alice can start tracking again with version "0".
	w = call("PUT", meURL, "alice", fmt.Sprintf(`{"edition_id":%q,"version":"0","status":"want_to_read"}`, edID), 200)
	mine = decodeMine(w)
	if mine.Version != "1" || mine.Status != StatusWantToRead || mine.Done != 0 {
		t.Fatalf("expected fresh tracking row after DELETE, got %+v", mine)
	}

}

func TestZeroChapterPageTrackingAndRangesIntegration(t *testing.T) {
	database := testIntegrationDB(t)
	ctx := t.Context()

	spaceID := uuid.New()
	bookID := uuid.New()
	pagedZeroEd := uuid.New()
	unpagedZeroEd := uuid.New()
	rangedEd := uuid.New()
	ch1, ch2 := uuid.New(), uuid.New()

	tx, err := database.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO shelf.profiles (id, display_name) VALUES ('alice', 'Alice'), ('bob', 'Bob')`, nil},
		{`INSERT INTO shelf.spaces (id, name, owner_witness) VALUES ($1, 'Pages Club', 'alice')`, []any{spaceID}},
		{`INSERT INTO shelf.members (space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress)
			VALUES ($1, 'alice', true, true, true, true, true, true),
			       ($1, 'bob', false, false, false, false, false, true)`, []any{spaceID}},
		{`INSERT INTO shelf.books (id, space_id, title, author, norm_title, norm_author, created_by)
			VALUES ($1, $2, 'Page Book', 'Author', 'page book', 'author', 'alice')`, []any{bookID, spaceID}},
		{`INSERT INTO shelf.editions (id, space_id, book_id, label, pages, toc_source)
			VALUES ($1, $4, $5, 'Zero With Pages', 250, 'manual'),
			       ($2, $4, $5, 'Zero No Pages', NULL, 'manual'),
			       ($3, $4, $5, 'Ranged Chapters', 200, 'manual')`, []any{pagedZeroEd, unpagedZeroEd, rangedEd, spaceID, bookID}},
		{`INSERT INTO shelf.chapters (id, edition_id, title, position, start_page, end_page)
			VALUES ($1, $3, 'Part 1', 0, 1, 100),
			       ($2, $3, 'Part 2', 1, 101, 200)`, []any{ch1, ch2, rangedEd}},
	} {
		if _, err := tx.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			_ = tx.Rollback(ctx)
			t.Fatalf("seed failed (%s): %v", stmt.sql, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	Register(router, database)
	handler := auth.Authenticate(staticVerifier{}, mux)

	call := func(method, path, user, body string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+user)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != wantStatus {
			t.Fatalf("%s %s as %s: status=%d, want %d; body=%s", method, path, user, w.Code, wantStatus, w.Body.String())
		}
		return w
	}
	decodeMine := func(w *httptest.ResponseRecorder) Mine {
		t.Helper()
		var out Mine
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	zeroPos := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/progress/position", spaceID, bookID, pagedZeroEd)
	unpagedPos := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/progress/position", spaceID, bookID, unpagedZeroEd)
	rangedPos := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/progress/position", spaceID, bookID, rangedEd)
	progressURL := fmt.Sprintf("/api/v1/spaces/%s/books/%s/progress", spaceID, bookID)

	// Unpaged 0-chapter edition rejects page mode.
	call("PUT", unpagedPos, "alice", `{"mode":"page","chapter_id":null,"page":10,"version":"0","edition_version":"1"}`, 422)
	// Clearing page when untracked returns 404 without creating a row.
	call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":null,"version":"0","edition_version":"1"}`, 404)
	// Out-of-bounds page rejected.
	call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":251,"version":"0","edition_version":"1"}`, 422)
	call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":0,"version":"0","edition_version":"1"}`, 422)

	// Start tracking 0-chapter edition with pages > 0 directly via mode=page, chapter_id=null.
	mine := decodeMine(call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":50,"version":"0","edition_version":"1"}`, 200))
	if mine.Version != "1" || mine.Status != StatusReading || mine.CurrentPage == nil || *mine.CurrentPage != 50 ||
		mine.Percent == nil || *mine.Percent != 20 || mine.CurrentChapterID != nil {
		t.Fatalf("unexpected initial 0-chapter page save: %+v", mine)
	}

	// Update page bookmark -> 125/250 = 50%.
	mine = decodeMine(call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":125,"version":"1","edition_version":"1"}`, 200))
	if mine.Version != "2" || mine.CurrentPage == nil || *mine.CurrentPage != 125 || mine.Percent == nil || *mine.Percent != 50 {
		t.Fatalf("unexpected updated 0-chapter page save: %+v", mine)
	}

	// Verify GET /progress exposes alice's standalone page & percent to bob.
	var prog Progress
	if err := json.Unmarshal(call("GET", progressURL, "bob", "", 200).Body.Bytes(), &prog); err != nil {
		t.Fatal(err)
	}
	if len(prog.Readers) != 1 || prog.Readers[0].CurrentPage == nil || *prog.Readers[0].CurrentPage != 125 ||
		prog.Readers[0].Percent == nil || *prog.Readers[0].Percent != 50 {
		t.Fatalf("unexpected reader visibility for 0-chapter page: %+v", prog.Readers)
	}

	// Clear standalone page bookmark.
	mine = decodeMine(call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":null,"version":"2","edition_version":"1"}`, 200))
	if mine.Version != "3" || mine.CurrentPage != nil || mine.Percent != nil {
		t.Fatalf("unexpected cleared 0-chapter page: %+v", mine)
	}

	// Save page again, then mark finished -> status=finished, percent=100, current_page cleared.
	mine = decodeMine(call("PUT", zeroPos, "alice", `{"mode":"page","chapter_id":null,"page":200,"version":"3","edition_version":"1"}`, 200))
	if mine.Percent == nil || *mine.Percent != 80 {
		t.Fatalf("expected 80%%, got %+v", mine)
	}
	mine = decodeMine(call("PUT", zeroPos, "alice", `{"mode":"finished","version":"4","edition_version":"1"}`, 200))
	if mine.Status != StatusFinished || mine.Percent == nil || *mine.Percent != 100 || mine.CurrentPage != nil {
		t.Fatalf("unexpected finished 0-chapter state: %+v", mine)
	}

	// Reset -> want_to_read, percent=nil, current_page=nil.
	mine = decodeMine(call("PUT", zeroPos, "alice", `{"mode":"reset","version":"5","edition_version":"1"}`, 200))
	if mine.Status != StatusWantToRead || mine.Percent != nil || mine.CurrentPage != nil {
		t.Fatalf("unexpected reset 0-chapter state: %+v", mine)
	}

	// Chaptered edition with start_page/end_page: smooth interpolation & requires chapter_id.
	mine = decodeMine(call("PUT", rangedPos, "bob", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"0","edition_version":"1"}`, ch1), 200))
	call("PUT", rangedPos, "bob", `{"mode":"page","chapter_id":null,"page":50,"version":"1","edition_version":"1"}`, 422)
	mine = decodeMine(call("PUT", rangedPos, "bob", fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":51,"version":"1","edition_version":"1"}`, ch1), 200))
	if mine.Percent == nil || *mine.Percent != 25 {
		t.Fatalf("expected smooth interpolated percent=25 (ch1 pp.1-100, page 51), got %+v", mine)
	}
	mine = decodeMine(call("PUT", rangedPos, "bob", fmt.Sprintf(`{"mode":"current","chapter_id":%q,"version":"2","edition_version":"1"}`, ch2), 200))
	mine = decodeMine(call("PUT", rangedPos, "bob", fmt.Sprintf(`{"mode":"page","chapter_id":%q,"page":151,"version":"3","edition_version":"1"}`, ch2), 200))
	if mine.Percent == nil || *mine.Percent != 75 {
		t.Fatalf("expected smooth interpolated percent=75 (ch2 pp.101-200, page 151), got %+v", mine)
	}
}

func TestValidStatus(t *testing.T) {
	for _, s := range []ReadingStatus{StatusWantToRead, StatusReading, StatusPaused, StatusFinished, StatusDNF} {
		if !ValidStatus(s) {
			t.Fatalf("ValidStatus(%q) = false, want true", s)
		}
	}
	for _, s := range []ReadingStatus{"", "completed", "READING", "dropped"} {
		if ValidStatus(s) {
			t.Fatalf("ValidStatus(%q) = true, want false", s)
		}
	}
}

func TestStaleVersionDiscriminator(t *testing.T) {
	edErr := staleVersion("edition_version", 7)
	if edErr.Status != http.StatusConflict || edErr.Code != "stale_version" || !strings.Contains(edErr.Message, "edition_version") {
		t.Fatalf("unexpected edition stale error: %+v", edErr)
	}
	trErr := staleVersion("tracking_version", 3)
	if trErr.Status != http.StatusConflict || trErr.Code != "stale_version" || !strings.Contains(trErr.Message, "tracking_version") {
		t.Fatalf("unexpected tracking stale error: %+v", trErr)
	}
	raw, err := json.Marshal(edErr)
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Details struct {
			CurrentVersion string `json:"current_version"`
		} `json:"details"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Details.CurrentVersion != "7" {
		t.Fatalf("expected details.current_version=7, got %s", raw)
	}
}
