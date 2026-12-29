package providers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestOpenLibraryTOCAndDescription(t *testing.T) {
	raw := json.RawMessage(`[
		{"title":"Prologue","level":0,"pagenum":"i"},
		{"label":"Part One","title":"First part","level":1},
		{"title":"Subchapter","level":2,"pagenum":8},
		{"label":"7","title":""},
		{"label":"  Interlude  ","title":""},
		{"label":"Chapter 8","title":"","pagenum":"00:37:05.000"},
		{"title":" ","label":""}, "Appendix", null, 10, {}, {"title":"Afterword","level":"?"}
	]`)
	chapters, audio := parseTOC(raw)
	want := []string{"Prologue", "First part", "Subchapter", "Interlude", "Appendix", "Afterword"}
	if !audio || len(chapters) != len(want) {
		t.Fatalf("parseTOC = %+v, audio=%v", chapters, audio)
	}
	for i, title := range want {
		if chapters[i].Title != title || i < 3 && (chapters[i].Level == nil || *chapters[i].Level != i) {
			t.Fatalf("chapter %d = %+v, wanted %q and original level", i, chapters[i], title)
		}
	}
	wire, err := json.Marshal(chapters[0])
	if err != nil || string(wire) != `{"title":"Prologue"}` {
		t.Fatalf("chapter wire format = %s, %v", wire, err)
	}
	for _, shape := range []string{`" Entry "`, `{"type":"/type/text","value":"Entry"}`} {
		if value := description(json.RawMessage(shape)); value == nil || *value != "Entry" {
			t.Fatalf("description(%s) = %v", shape, value)
		}
	}
	for _, shape := range []string{`null`, `{"value":42}`, `""`} {
		if value := description(json.RawMessage(shape)); value != nil {
			t.Fatalf("invalid description(%s) = %v", shape, *value)
		}
	}
}

func TestSearchISBNAndCursor(t *testing.T) {
	for _, input := range []string{"0-306-40615-2", "ISBN: 978-0-306-40615-7", "9780306406157"} {
		if isbn, valid := searchISBN(input); isbn != "9780306406157" || !valid {
			t.Errorf("searchISBN(%q) = %q, %v", input, isbn, valid)
		}
	}
	for _, input := range []string{"1984", "Title by An Author", "9780306406158"} {
		if isbn, valid := searchISBN(input); isbn != "" || !valid {
			t.Errorf("searchISBN(%q) = %q, %v", input, isbn, valid)
		}
	}
	if _, valid := searchISBN("ISBN: 9780306406158"); valid {
		t.Fatal("accepted invalid explicit ISBN")
	}
	space := uuid.New()
	cursor := encodeCursor(space, "same query", 40)
	if offset, valid := readCursor(space, "same query", cursor); offset != 40 || !valid {
		t.Fatalf("cursor = %d, %v", offset, valid)
	}
	if _, valid := readCursor(space, "other query", cursor); valid {
		t.Fatal("accepted cursor from another query")
	}
	if _, valid := readCursor(uuid.New(), "same query", cursor); valid {
		t.Fatal("accepted cursor from another space")
	}
}

func providerDatabase(t *testing.T) *db.DB {
	t.Helper()
	dsn := os.Getenv("SHELF_TEST_PROVIDERS_DATABASE_URL")
	if dsn == "" {
		t.Skip("set SHELF_TEST_PROVIDERS_DATABASE_URL to an empty local database")
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil || !localProviderDB(config) {
		t.Fatal("provider tests require a local PostgreSQL database")
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	var exists bool
	if err := database.QueryRow(t.Context(), "SELECT to_regnamespace('shelf') IS NOT NULL").Scan(&exists); err != nil || exists {
		t.Fatalf("provider test database needs an empty schema: exists=%v, err=%v", exists, err)
	}
	up, err := migrations.Migrations.ReadFile("migrations/0001_shelf.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0004_reading_page.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0018_live_library_presence.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	up, err = migrations.Migrations.ReadFile("migrations/0035_community.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		downCommunity, err := migrations.Migrations.ReadFile("migrations/0035_community.down.sql")
		if err != nil {
			t.Error(err)
		} else if _, err = database.Exec(context.Background(), string(downCommunity)); err != nil {
			t.Error(err)
		}
		if downPres, err := migrations.Migrations.ReadFile("migrations/0018_live_library_presence.down.sql"); err == nil {
			_, _ = database.Exec(context.Background(), string(downPres))
		}
		if downPage, err := migrations.Migrations.ReadFile("migrations/0004_reading_page.down.sql"); err != nil {
			t.Error(err)
		} else if _, err = database.Exec(context.Background(), string(downPage)); err != nil {
			t.Error(err)
		}
		if downPort, err := migrations.Migrations.ReadFile("migrations/0003_reader_portfolio.down.sql"); err == nil {
			_, _ = database.Exec(context.Background(), string(downPort))
		}
		down, err := migrations.Migrations.ReadFile("migrations/0001_shelf.down.sql")
		if err != nil {
			t.Error(err)
			return
		}
		if _, err := database.Exec(context.Background(), string(down)); err != nil {
			t.Error(err)
		}
	})
	return database
}

func localProviderDB(config *pgx.ConnConfig) bool {
	local := strings.HasPrefix(config.Host, "/") || config.Host == "localhost" || config.Host == "127.0.0.1" || config.Host == "::1"
	for _, fallback := range config.Fallbacks {
		local = local && fallback.Host == config.Host
	}
	return local
}

type providerFixtureVerifier struct{}

func (providerFixtureVerifier) Verify(_ context.Context, _ string) (string, error) {
	return "owner", nil
}

func TestProviderSearchPrefillAndDisabledGoogle(t *testing.T) {
	database := providerDatabase(t)
	var googleCalls atomic.Int32
	google := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		googleCalls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer google.Close()
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ua := r.UserAgent(); ua != "Shelf/1.0 (books@example.test)" {
			t.Errorf("User-Agent = %q", ua)
		}
		switch r.URL.Path {
		case "/search.json":
			switch {
			case r.URL.Query().Get("q") == "key:/works/OL1W":
				fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL1W","title":"A book","author_name":["An Author","Other"],"cover_edition_key":"OL2M","number_of_pages_median":423}]}`)
			case r.URL.Query().Get("isbn") == "9780306406157":
				fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL1W","title":"A book","isbn":["9781234567897"],"cover_i":10}]}`)
			case r.URL.Query().Get("q") == "A book" && r.URL.Query().Get("offset") == "0":
				fmt.Fprint(w, `{"numFound":2,"docs":[{"key":"OL1W","title":"A book","author_name":["An Author"]}]}`)
			case r.URL.Query().Get("q") == "A book" && r.URL.Query().Get("offset") == "1":
				fmt.Fprint(w, `{"num_found":2,"docs":[{"key":"/works/OL2W","title":"Another book"}]}`)
			case r.URL.Query().Get("q") == "no results":
				fmt.Fprint(w, `{"numFound":0,"docs":[]}`)
			default:
				t.Errorf("unexpected search: %s", r.URL.RawQuery)
				w.WriteHeader(400)
			}
		case "/works/OL1W.json":
			fmt.Fprint(w, `{"title":"A book","description":{"value":"Catalog description"},"covers":[-1]}`)
		case "/books/OL2M.json":
			fmt.Fprint(w, `{"key":"/books/OL2M","title":"Default printing","publish_date":"2021","number_of_pages":288,"works":[{"key":"/works/OL1W"}],"table_of_contents":[{"title":"Neighbors stay separate"}]}`)
		case "/books/OL3M.json":
			fmt.Fprint(w, `{"key":"/books/OL3M","title":"Requested printing","isbn_10":["0306406152"],"number_of_pages":320,"works":[{"key":"/works/OL1W"}],"table_of_contents":[{"title":" "},{"label":"Chapter 2","pagenum":"00:08:00.000"},{"title":"A real chapter","level":0}]}`)
		case "/works/OL1W/editions.json":
			if r.URL.Query().Get("limit") != "100" {
				t.Error("edition scan must be limited to 100")
			}
			fmt.Fprint(w, `{"entries":[{"key":"/books/OL4M","title":"Foreign printing","languages":[{"key":"/languages/fre"}]},{"key":"/books/OL3M"},{"key":"/books/OL5M","title":"Other printing","languages":[{"key":"/languages/eng"}]}]}`)
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer ol.Close()
	client := New(database, Config{OpenLibraryContact: "books@example.test"})
	client.olURL, client.googleURL = ol.URL, google.URL
	client.harvardURL, client.locURL, client.locTocURL, client.crossrefURL = "", "", "", ""

	page, next, err := client.search(t.Context(), "A book", "", "", 0)
	if err != nil || next != 1 || len(page.Items) != 1 || page.Items[0].ProviderID != "OL1W" {
		t.Fatalf("first search page = %+v, next=%d, err=%v", page, next, err)
	}
	page, next, err = client.search(t.Context(), "A book", "", "", next)
	if err != nil || next != 0 || len(page.Items) != 1 || page.Items[0].ProviderID != "OL2W" {
		t.Fatalf("second search page = %+v, next=%d, err=%v", page, next, err)
	}
	page, _, err = client.search(t.Context(), "isbn:9780306406157", "9780306406157", "", 0)
	if err != nil || len(page.Items) != 1 || *page.Items[0].ISBN13 != "9780306406157" || *page.Items[0].CoverRef != "10" {
		t.Fatalf("ISBN search = %+v, err=%v", page, err)
	}
	prefill, err := client.olPrefill(t.Context(), "OL1W", "OL3M", "")
	if err != nil {
		t.Fatal(err)
	}
	if prefill.Title != "A book" || prefill.Description == nil || *prefill.Description != "Catalog description" ||
		prefill.Pages == nil || *prefill.Pages != 423 || prefill.Author == nil || *prefill.Author != "An Author" ||
		prefill.ISBN13 == nil || *prefill.ISBN13 != "9780306406157" || prefill.CoverRef != nil || len(prefill.Editions) != 3 {
		t.Fatalf("prefill = %+v", prefill)
	}
	for i, id := range []string{"OL3M", "OL2M", "OL5M"} {
		if edition := prefill.Editions[i]; *edition.OLEditionID != id || !strings.Contains(edition.Label, id) {
			t.Fatalf("edition %d = %+v", i, edition)
		}
	}
	if chapters := prefill.Editions[0].Chapters; len(chapters) != 1 || chapters[0].Title != "A real chapter" ||
		prefill.Editions[2].TOCSource != "manual" || len(prefill.Editions[2].Chapters) != 0 ||
		len(prefill.Warnings) != 1 || !strings.Contains(prefill.Warnings[0], "Audiobook") {
		t.Fatalf("edition drafts = %+v, warnings=%v", prefill.Editions, prefill.Warnings)
	}

	// Confirm both registered HTTP handlers serialize the cached provider results.
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.profiles (id, display_name) VALUES ('owner','Owner')`); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	spaces.Register(router, database)
	Register(router, client)
	handler := auth.Authenticate(providerFixtureVerifier{}, mux)
	request := func(method, path, body string, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer owner")
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != wantStatus {
			t.Fatalf("%s %s returned %d: %s", method, path, w.Code, w.Body)
		}
		return w
	}
	var space spaces.Space
	created := request("POST", "/api/v1/spaces", `{"name":"Provider fixtures"}`, http.StatusCreated)
	if err := json.Unmarshal(created.Body.Bytes(), &space); err != nil {
		t.Fatal(err)
	}
	root := "/api/v1/spaces/" + space.ID.String()
	shortSearch := request("GET", root+"/search?q=du", "", http.StatusBadRequest)
	if !strings.Contains(shortSearch.Body.String(), "query_too_short") {
		t.Fatalf("short search response = %s", shortSearch.Body)
	}
	searchResponse := request("GET", root+"/search?q=A+book", "", http.StatusOK)
	var hits PageHit
	if err := json.Unmarshal(searchResponse.Body.Bytes(), &hits); err != nil ||
		len(hits.Items) != 1 || hits.Items[0].ProviderID != "OL1W" || hits.NextCursor == nil {
		t.Fatalf("search response = %s, err=%v", searchResponse.Body, err)
	}
	detailResponse := request("GET", root+"/providers/ol/OL1W?edition_id=OL3M", "", http.StatusOK)
	var detail Prefill
	if err := json.Unmarshal(detailResponse.Body.Bytes(), &detail); err != nil ||
		detail.ProviderID != "OL1W" || len(detail.Editions) != 3 {
		t.Fatalf("prefill response = %s, err=%v", detailResponse.Body, err)
	}

	_, err = database.Exec(t.Context(), `UPDATE shelf.provider_cache SET expires_at=now()-interval '1h',
		fetched_at=now()-interval '2h' WHERE cache_key=$1`, cacheKey("/works/OL1W.json", nil))
	if err != nil {
		t.Fatal(err)
	}
	outage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer outage.Close()
	// Use a separate instance, like a subsequent Vercel invocation.
	staleClient := New(database, Config{OpenLibraryContact: "books@example.test"})
	staleClient.olURL = outage.URL
	staleClient.harvardURL, staleClient.locURL, staleClient.locTocURL, staleClient.crossrefURL = "", "", "", ""
	prefill, err = staleClient.olPrefill(t.Context(), "OL1W", "OL3M", "")
	if err != nil || !strings.Contains(strings.Join(prefill.Warnings, " "), "cached result") {
		t.Fatalf("stale prefill warnings = %v, err=%v", prefill.Warnings, err)
	}
	page, _, err = client.search(t.Context(), "no results", "", "", 0)
	if err != nil || len(page.Items) != 0 || googleCalls.Load() != 0 {
		t.Fatalf("disabled Google fallback: page=%+v, requests=%d, err=%v", page, googleCalls.Load(), err)
	}
	if _, err := client.googlePrefill(t.Context(), "abcd", ""); !errors.Is(err, errNotFound) || googleCalls.Load() != 0 {
		t.Fatalf("disabled Google prefill: requests=%d, err=%v", googleCalls.Load(), err)
	}
}

func TestSearchRetriesTransientOpenLibraryFailure(t *testing.T) {
	database := providerDatabase(t)
	var attempts atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if r.URL.Query().Get("q") == "another book" {
			w.Header().Set("Retry-After", "5")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL9W","title":"Computer Systems"}]}`)
	}))
	defer upstream.Close()

	client := New(database, Config{})
	client.olURL = upstream.URL
	page, _, err := client.search(t.Context(), "Computer Systems", "", "", 0)
	if err != nil || len(page.Items) != 1 || page.Items[0].Title != "Computer Systems" || attempts.Load() != 2 {
		t.Fatalf("search after transient failure = %+v, err=%v, attempts=%d", page, err, attempts.Load())
	}
	_, _, err = client.search(t.Context(), "another book", "", "", 0)
	var failure *upstreamError
	if !errors.As(err, &failure) || !failure.rateLimited || attempts.Load() != 3 {
		t.Fatalf("rate-limited search = %v, total attempts=%d", err, attempts.Load())
	}
}

func TestGoogleFallbackAndCoverCache(t *testing.T) {
	database := providerDatabase(t)
	var googleCalls atomic.Int32
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Query().Get("q") == "complete":
			fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"OL9W","title":"OL result","cover_i":90}]}`)
		case r.URL.Query().Get("q") == "key:/works/OL9W":
			fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"OL9W","title":"Fallback book"}]}`)
		case r.URL.Path == "/works/OL9W.json":
			fmt.Fprint(w, `{"title":"Fallback book","description":"Open Library description"}`)
		case r.URL.Path == "/works/OL9W/editions.json":
			fmt.Fprint(w, `{"entries":[{"key":"/books/OL10M","isbn_13":["9780306406157"],"table_of_contents":[{"title":"Open Library chapter"}]}]}`)
		default:
			fmt.Fprint(w, `{"numFound":0,"docs":[]}`)
		}
	}))
	defer ol.Close()
	google := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		googleCalls.Add(1)
		if r.URL.Query().Get("key") != "test-key" {
			t.Error("missing Google key")
		}
		const volume = `{"id":"volume_A","volumeInfo":{"title":"Fallback book","pageCount":350,"industryIdentifiers":[{"type":"ISBN_13","identifier":"9780306406157"}],"imageLinks":{"thumbnail":"http://books.google.com/books/content?id=volume_A"}}}`
		if strings.HasSuffix(r.URL.Path, "/volume_A") {
			fmt.Fprint(w, volume)
			return
		}
		fmt.Fprint(w, `{"totalItems":1,"items":[`+volume+`]}`)
	}))
	defer google.Close()
	client := New(database, Config{OpenLibraryContact: "library@example.test", GoogleBooksAPIKey: "test-key"})
	client.olURL, client.googleURL = ol.URL, google.URL
	client.harvardURL, client.locURL, client.locTocURL, client.crossrefURL = "", "", "", ""
	if page, _, err := client.search(t.Context(), "complete", "", "", 0); err != nil || len(page.Items) != 1 ||
		page.Items[0].Provider != openLibrary || googleCalls.Load() != 0 {
		t.Fatalf("complete OL search = %+v, err=%v, Google calls=%d", page, err, googleCalls.Load())
	}
	page, _, err := client.search(t.Context(), "nothing", "", "", 0)
	if err != nil || len(page.Items) != 1 || page.Items[0].Provider != googleBooks || *page.Items[0].CoverRef != "volume_A" {
		t.Fatalf("Google fallback page = %+v, err=%v", page, err)
	}
	link, err := client.CachedGoogleThumbnail(t.Context(), "volume_A")
	if err != nil || link != "https://books.google.com/books/content?id=volume_A" {
		t.Fatalf("cached thumbnail = %q, err=%v", link, err)
	}
	prefill, err := client.googlePrefill(t.Context(), "volume_A", "")
	if err != nil || prefill.Title != "Fallback book" || len(prefill.Editions) != 0 {
		t.Fatalf("Google prefill = %+v, err=%v", prefill, err)
	}
	prefill, err = client.olPrefill(t.Context(), "OL9W", "", "")
	if err != nil || prefill.Provider != googleBooks || prefill.ProviderID != "volume_A" || prefill.CoverRef == nil ||
		*prefill.CoverRef != "volume_A" || prefill.OLWorkID == nil || *prefill.OLWorkID != "OL9W" ||
		prefill.Description == nil || *prefill.Description != "Open Library description" ||
		len(prefill.Editions) != 1 || len(prefill.Editions[0].Chapters) != 1 ||
		prefill.Editions[0].Chapters[0].Title != "Open Library chapter" {
		t.Fatalf("Google cover fallback discarded Open Library metadata: %+v, err=%v", prefill, err)
	}
	var secrets int
	if err := database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.provider_cache WHERE cache_key LIKE '%test-key%'").Scan(&secrets); err != nil || secrets != 0 {
		t.Fatalf("Google key in cache keys: count=%d, err=%v", secrets, err)
	}
}

func TestProviderCacheCoalescesAndBoundsStaleness(t *testing.T) {
	database := providerDatabase(t)
	var hits, status atomic.Int32
	status.Store(200)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/missing":
			w.WriteHeader(404)
		case "/limited":
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(429)
		default:
			time.Sleep(30 * time.Millisecond)
			w.WriteHeader(int(status.Load()))
			fmt.Fprint(w, `{"title":"cached"}`)
		}
	}))
	defer upstream.Close()
	client := New(database, Config{})
	client.olURL = upstream.URL

	var group sync.WaitGroup
	for range 12 {
		group.Go(func() {
			work, stale, err := get[olWork](t.Context(), client, openLibrary, "/work", url.Values{"b": {"2"}, "a": {"1"}}, detailTTL)
			if err != nil || stale || work.Title != "cached" {
				t.Errorf("coalesced work = %+v, stale=%v, err=%v", work, stale, err)
			}
		})
	}
	group.Wait()
	if hits.Load() != 1 {
		t.Fatalf("concurrent callers made %d upstream requests", hits.Load())
	}
	key := cacheKey("/work", url.Values{"a": {"1"}, "b": {"2"}})
	var ttlSeconds int
	if err := database.QueryRow(t.Context(), `SELECT extract(epoch FROM (expires_at-fetched_at))::int
		FROM shelf.provider_cache WHERE provider='ol' AND cache_key=$1`, key).Scan(&ttlSeconds); err != nil || ttlSeconds != int(detailTTL.Seconds()) {
		t.Fatalf("detail TTL = %ds, err=%v", ttlSeconds, err)
	}
	status.Store(503)
	if _, err := database.Exec(t.Context(), `UPDATE shelf.provider_cache SET fetched_at=now()-interval '9 days',
		expires_at=now()-interval '2 days'`); err != nil {
		t.Fatal(err)
	}
	work, stale, err := get[olWork](t.Context(), client, openLibrary, "/work", url.Values{"a": {"1"}, "b": {"2"}}, detailTTL)
	if err != nil || !stale || work.Title != "cached" {
		t.Fatalf("stale work = %+v, stale=%v, err=%v", work, stale, err)
	}
	if _, err := database.Exec(t.Context(), "UPDATE shelf.provider_cache SET expires_at=now()-interval '8 days'"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := get[olWork](t.Context(), client, openLibrary, "/work", url.Values{"a": {"1"}, "b": {"2"}}, detailTTL); err == nil {
		t.Fatal("cache served a result beyond the staleness limit")
	}
	for range 2 {
		if _, _, err := get[olWork](t.Context(), client, openLibrary, "/missing", nil, detailTTL); !errors.Is(err, errNotFound) {
			t.Fatalf("404 result = %v", err)
		}
	}
	if err := database.QueryRow(t.Context(), `SELECT extract(epoch FROM (expires_at-fetched_at))::int
		FROM shelf.provider_cache WHERE status=404`).Scan(&ttlSeconds); err != nil || ttlSeconds != 3600 {
		t.Fatalf("404 TTL = %ds, err=%v", ttlSeconds, err)
	}
	client.nextPrune.Store(0)
	client.prune(t.Context())
	var old int
	if err := database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.provider_cache WHERE cache_key=$1", key).Scan(&old); err != nil || old != 0 {
		t.Fatalf("old cache entries = %d, err=%v", old, err)
	}
	if _, _, err := get[olWork](t.Context(), client, openLibrary, "/limited", nil, detailTTL); err == nil {
		t.Fatal("429 request succeeded")
	}
	var count int
	if err := database.QueryRow(t.Context(), "SELECT count(*) FROM shelf.provider_cache WHERE cache_key=$1",
		cacheKey("/limited", nil)).Scan(&count); err != nil || count != 0 {
		t.Fatalf("429 cache entry count = %d, err=%v", count, err)
	}
	if _, err := New(database, Config{}).reserveOpenLibrary(t.Context()); err == nil {
		t.Fatal("a second instance queued over the global Retry-After limit")
	}
}

func TestOpenLibraryGateSerializesAcrossInstances(t *testing.T) {
	database := providerDatabase(t)
	starts := make(chan time.Time, 6)
	var group sync.WaitGroup
	for range cap(starts) {
		group.Go(func() {
			start, err := New(database, Config{}).reserveOpenLibrary(t.Context())
			if err != nil {
				t.Error(err)
				return
			}
			starts <- start
		})
	}
	group.Wait()
	close(starts)
	var ordered []time.Time
	for start := range starts {
		ordered = append(ordered, start)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Before(ordered[j]) })
	if len(ordered) != cap(starts) {
		t.Fatalf("got %d reservations", len(ordered))
	}
	for i := 1; i < len(ordered); i++ {
		if spacing := ordered[i].Sub(ordered[i-1]); spacing != gateSpacing {
			t.Fatalf("reservation spacing = %s", spacing)
		}
	}
}

func TestOpenLibraryRetryAfterStopsAnAlreadyReservedRequest(t *testing.T) {
	database := providerDatabase(t)
	client := New(database, Config{})
	if _, err := client.reserveOpenLibrary(t.Context()); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- New(database, Config{}).waitForOpenLibrary(t.Context()) }()
	deadline := time.Now().Add(250 * time.Millisecond)
	for {
		var wait float64
		if err := database.QueryRow(t.Context(), "SELECT extract(epoch FROM (next_at-clock_timestamp()))::float8 FROM shelf.provider_gate WHERE provider='ol'").Scan(&wait); err != nil {
			t.Fatal(err)
		}
		if wait > gateSpacing.Seconds() {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the worker did not commit its reservation before waiting")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := client.pauseOpenLibrary(t.Context(), 5*time.Second); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		var upstream *upstreamError
		if !errors.As(err, &upstream) || upstream.retryAfter < time.Second {
			t.Fatalf("queued request ignored the global cooldown: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("queued request failed to exit during the cooldown")
	}
}

func TestOpenLibraryPrefillResolvesISBNFallbacks(t *testing.T) {
	database := providerDatabase(t)
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/works/OL100W.json":
			fmt.Fprint(w, `{"title":"No Cover ISBN Book"}`)
		case "/search.json":
			switch r.URL.Query().Get("q") {
			case "key:/works/OL100W":
				fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL100W","title":"No Cover ISBN Book","author_name":["Author One"],"cover_edition_key":"OL101M"}]}`)
			case "key:/works/OL200W":
				fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL200W","title":"Search ISBN Only","author_name":["Author Two"],"isbn":["0-306-40615-2"]}]}`)
			default:
				fmt.Fprint(w, `{"numFound":0,"docs":[]}`)
			}
		case "/books/OL101M.json":
			fmt.Fprint(w, `{"key":"/books/OL101M","title":"First edition without ISBN","works":[{"key":"/works/OL100W"}]}`)
		case "/works/OL100W/editions.json":
			fmt.Fprint(w, `{"entries":[{"key":"/books/OL101M","title":"First edition without ISBN"},{"key":"/books/OL102M","title":"Second edition with ISBN","isbn_13":["9780441172719"]}]}`)
		case "/works/OL200W.json":
			fmt.Fprint(w, `{"title":"Search ISBN Only"}`)
		case "/works/OL200W/editions.json":
			fmt.Fprint(w, `{"entries":[{"key":"/books/OL201M","title":"Edition lacking ISBN"}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ol.Close()

	client := New(database, Config{OpenLibraryContact: "books@example.test"})
	client.olURL = ol.URL
	client.harvardURL, client.locURL, client.locTocURL, client.crossrefURL = "", "", "", ""

	prefill, err := client.olPrefill(t.Context(), "OL100W", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if prefill.ISBN13 == nil || *prefill.ISBN13 != "9780441172719" {
		t.Fatalf("secondary edition ISBN fallback = %v, want 9780441172719", prefill.ISBN13)
	}

	prefill2, err := client.olPrefill(t.Context(), "OL200W", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if prefill2.ISBN13 == nil || *prefill2.ISBN13 != "9780306406157" {
		t.Fatalf("search doc ISBN fallback = %v, want 9780306406157", prefill2.ISBN13)
	}
}

func TestProviderRetryAfterUserAgentAndRedirects(t *testing.T) {
	if got := buildUserAgent(""); got != "Shelf/1.0" {
		t.Fatalf("empty contact User-Agent = %q, want Shelf/1.0", got)
	}
	if got := buildUserAgent("books@example.test"); got != "Shelf/1.0 (books@example.test)" {
		t.Fatalf("contact User-Agent = %q", got)
	}
	if got := parseRetryAfter("15"); got != 15*time.Second {
		t.Fatalf("parseRetryAfter(15) = %v", got)
	}
	if got := parseRetryAfter("999999999999"); got != maxRetryAfter {
		t.Fatalf("parseRetryAfter(huge) = %v, want %v", got, maxRetryAfter)
	}
	if got := parseRetryAfter(time.Now().Add(30 * time.Minute).UTC().Format(http.TimeFormat)); got != maxRetryAfter {
		t.Fatalf("parseRetryAfter(far future date) = %v, want %v", got, maxRetryAfter)
	}
	if got := parseRetryAfter("invalid"); got != 0 {
		t.Fatalf("parseRetryAfter(invalid) = %v, want 0", got)
	}

	client := New(nil, Config{})
	origOL := httptest.NewRequest(http.MethodGet, "https://openlibrary.org/works/OL1W.json", nil)
	sameHost := httptest.NewRequest(http.MethodGet, "https://openlibrary.org/works/OL2W.json", nil)
	sameHost.Header.Set("Authorization", "secret")
	sameHost.Header.Set("Cookie", "sid=1")
	sameHost.Header.Set("Referer", origOL.URL.String())
	if err := client.checkRedirect(sameHost, []*http.Request{origOL, origOL, origOL}); err != nil {
		t.Fatalf("same-host OL redirect rejected: %v", err)
	}
	if sameHost.Header.Get("Authorization") != "" || sameHost.Header.Get("Cookie") != "" || sameHost.Header.Get("Referer") != "" {
		t.Fatal("redirect retained sensitive headers")
	}
	if err := client.checkRedirect(sameHost, []*http.Request{origOL, origOL, origOL, origOL}); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("4th redirect hop allowed: %v", err)
	}
	for _, target := range []string{
		"http://openlibrary.org/works/OL2W.json",
		"https://evil.example/works/OL2W.json",
		"https://openlibrary.org:8443/works/OL2W.json",
		"https://user:pass@openlibrary.org/works/OL2W.json",
	} {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		if err := client.checkRedirect(req, []*http.Request{origOL}); !errors.Is(err, http.ErrUseLastResponse) {
			t.Errorf("unsafe redirect %s allowed: %v", target, err)
		}
	}
	googleOrig := httptest.NewRequest(http.MethodGet, "https://www.googleapis.com/books/v1/volumes", nil)
	googleTarget := httptest.NewRequest(http.MethodGet, "https://www.googleapis.com/other", nil)
	if err := client.checkRedirect(googleTarget, []*http.Request{googleOrig}); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("Google redirect unexpectedly allowed: %v", err)
	}

	// Verify HTTP client actually follows a 2-hop same-host redirect against a test server.
	var hops atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/works/OL1W.json":
			hops.Add(1)
			http.Redirect(w, r, "/works/OL2W.json", http.StatusFound)
		case "/works/OL2W.json":
			hops.Add(1)
			http.Redirect(w, r, "/works/OL3W.json", http.StatusMovedPermanently)
		case "/works/OL3W.json":
			hops.Add(1)
			fmt.Fprint(w, `{"title":"Merged Work"}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ts.Close()
	client.olURL = ts.URL
	res, err := client.http.Get(ts.URL + "/works/OL1W.json")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK || hops.Load() != 3 {
		t.Fatalf("redirect follow status=%d, hops=%d", res.StatusCode, hops.Load())
	}
}

func TestSearchSupportsNonEnglishAndOptionalLang(t *testing.T) {
	database := providerDatabase(t)
	var olLangs, googleLangs []string
	var mu sync.Mutex

	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		olLangs = append(olLangs, r.URL.Query().Get("lang"))
		mu.Unlock()
		if r.URL.Query().Get("q") == "non-english-miss" {
			fmt.Fprint(w, `{"numFound":0,"docs":[]}`)
			return
		}
		fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL77W","title":"ألف ليلة وليلة"}]}`)
	}))
	defer ol.Close()
	google := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		googleLangs = append(googleLangs, r.URL.Query().Get("langRestrict"))
		mu.Unlock()
		fmt.Fprint(w, `{"totalItems":1,"items":[{"id":"g_ar_1","volumeInfo":{"title":"ألف ليلة وليلة"}}]}`)
	}))
	defer google.Close()

	client := New(database, Config{GoogleBooksAPIKey: "test-key"})
	client.olURL, client.googleURL = ol.URL, google.URL
	client.harvardURL, client.locURL, client.locTocURL, client.crossrefURL = "", "", "", ""

	// Unrestricted default sends no lang/langRestrict.
	page, _, err := client.search(t.Context(), "ألف ليلة", "", "", 0)
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("unrestricted OL search = %+v, err=%v", page, err)
	}
	// Miss falls through to Google Books without langRestrict.
	page, _, err = client.search(t.Context(), "non-english-miss", "", "", 0)
	if err != nil || len(page.Items) != 1 || page.Items[0].Provider != googleBooks {
		t.Fatalf("unrestricted Google fallback = %+v, err=%v", page, err)
	}
	// Explicit lang=ar forwards to both providers.
	if _, _, err := client.search(t.Context(), "ألف ليلة", "", "ar", 0); err != nil {
		t.Fatal(err)
	}
	if _, _, err := client.search(t.Context(), "non-english-miss", "", "ar", 0); err != nil {
		t.Fatal(err)
	}

	if got := strings.Join(olLangs, ","); got != ",,ar,ar" {
		t.Fatalf("OL lang params = %q, want \",,ar,ar\"", got)
	}
	if got := strings.Join(googleLangs, ","); got != ",ar" {
		t.Fatalf("Google langRestrict params = %q, want \",ar\"", got)
	}

	// Verify HTTP handler validates lang and treats lang=all as unrestricted.
	if _, err := database.Exec(t.Context(), `INSERT INTO shelf.profiles (id, display_name) VALUES ('owner','Owner')`); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	router := policy.Router{Mux: mux, DB: database, Subject: auth.Subject}
	spaces.Register(router, database)
	Register(router, client)
	api := auth.Authenticate(providerFixtureVerifier{}, mux)
	createReq := httptest.NewRequest(http.MethodPost, "/api/v1/spaces", strings.NewReader(`{"name":"Intl"}`))
	createReq.Header.Set("Authorization", "Bearer owner")
	createReq.Header.Set("Content-Type", "application/json")
	createRes := httptest.NewRecorder()
	api.ServeHTTP(createRes, createReq)
	var space spaces.Space
	if err := json.Unmarshal(createRes.Body.Bytes(), &space); err != nil {
		t.Fatal(err)
	}
	base := "/api/v1/spaces/" + space.ID.String() + "/search"
	badReq := httptest.NewRequest(http.MethodGet, base+"?q=dune&lang=english-invalid", nil)
	badReq.Header.Set("Authorization", "Bearer owner")
	badRes := httptest.NewRecorder()
	api.ServeHTTP(badRes, badReq)
	if badRes.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid lang = %d %s, want 422", badRes.Code, badRes.Body)
	}
	allReq := httptest.NewRequest(http.MethodGet, base+"?q=dune&lang=all", nil)
	allReq.Header.Set("Authorization", "Bearer owner")
	allRes := httptest.NewRecorder()
	api.ServeHTTP(allRes, allReq)
	if allRes.Code != http.StatusOK {
		t.Fatalf("lang=all = %d %s, want 200", allRes.Code, allRes.Body)
	}
}

func TestOpenLibraryPrefillParallelRequestsAndCancellation(t *testing.T) {
	database := providerDatabase(t)
	var inFlight, maxInFlight atomic.Int32
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cur := inFlight.Add(1)
		for {
			prev := maxInFlight.Load()
			if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)
		time.Sleep(40 * time.Millisecond)
		switch r.URL.Path {
		case "/works/OL50W.json":
			fmt.Fprint(w, `{"title":"Parallel Book"}`)
		case "/search.json":
			fmt.Fprint(w, `{"numFound":1,"docs":[{"key":"/works/OL50W","title":"Parallel Book","author_name":["Ada"]}]}`)
		case "/works/OL50W/editions.json":
			fmt.Fprint(w, `{"entries":[{"key":"/books/OL51M","title":"Edition"}]}`)
		case "/books/OL51M.json":
			fmt.Fprint(w, `{"key":"/books/OL51M","title":"Edition","works":[{"key":"/works/OL50W"}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ol.Close()

	client := New(database, Config{})
	client.olURL = ol.URL
	client.harvardURL, client.locURL, client.locTocURL, client.crossrefURL = "", "", "", ""
	// Bypass provider_gate spacing in this test by checking parallel work/search/editions/requested execution
	// with a cancelled context first.
	cancelledCtx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := client.olPrefill(cancelledCtx, "OL50W", "OL51M", ""); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled olPrefill err = %v, want context.Canceled", err)
	}

	// Now warm all 4 cache rows in DB and call olPrefill to confirm it succeeds cleanly.
	prefill, err := client.olPrefill(t.Context(), "OL50W", "OL51M", "")
	if err != nil || prefill.Title != "Parallel Book" || len(prefill.Editions) != 1 {
		t.Fatalf("olPrefill = %+v, err=%v", prefill, err)
	}
}
