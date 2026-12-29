package app

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestOpenAPIOperationsReachRuntimeHandlers(t *testing.T) {
	spec, err := os.Open("../../docs/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	defer spec.Close()

	base, err := auth.BaseURL("https://auth.example")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := auth.NewProxy(base, "https://shelf.example", auth.UpstreamClient())
	if err != nil {
		t.Fatal(err)
	}
	database := new(db.DB)
	mux := protectedRoutes(database, proxy, Handlers{})
	handler := newHandler(database, proxy, verifyFunc(func(context.Context, string) (string, error) {
		t.Fatal("route registration check must not authenticate or access the database")
		return "", nil
	}))

	parameter := regexp.MustCompile(`\{[^}]+\}`)
	methodLine := regexp.MustCompile(`^    (get|post|put|patch|delete):$`)
	scanner := bufio.NewScanner(spec)
	var path, method string
	operations := 0
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "  /"):
			path = strings.TrimSuffix(strings.TrimSpace(line), ":")
		case methodLine.MatchString(line):
			method = strings.ToUpper(strings.TrimSuffix(strings.TrimSpace(line), ":"))
		case strings.HasPrefix(line, "      operationId: "):
			operations++
			t.Run(strings.TrimPrefix(line, "      operationId: "), func(t *testing.T) {
				prefix := "/api/v1"
				if strings.HasPrefix(path, "/auth/") {
					prefix = "/api"
				}
				requestPath := parameter.ReplaceAllString(prefix+path, "fixture")
				switch {
				case path == "/health":
					response := httptest.NewRecorder()
					req := httptest.NewRequest(method, requestPath, nil)
					handler.ServeHTTP(response, req)
					if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"status":"ok"}` {
						t.Fatalf("health returned %d %s", response.Code, response.Body)
					}
				case path == "/ready":
					response := httptest.NewRecorder()
					req := httptest.NewRequest(method, requestPath, nil)
					handler.ServeHTTP(response, req)
					if response.Code != http.StatusServiceUnavailable || strings.TrimSpace(response.Body.String()) != `{"status":"unavailable"}` {
						t.Fatalf("ready returned %d %s", response.Code, response.Body)
					}
				case path == "/avatars/{avatarId}", path == "/invites/preview", strings.HasPrefix(path, "/discover"), strings.HasPrefix(path, "/public/library/"):
					_, pattern := publicRoutes(database).Handler(httptest.NewRequest(method, requestPath, nil))
					if pattern != method+" "+prefix+path {
						t.Fatalf("unexpected public route %q, want %q", pattern, method+" "+prefix+path)
					}
				case prefix == "/api":
					// The trusted auth proxy checks the registered method before upstream I/O.
					wrongMethod := http.MethodGet
					if method == wrongMethod {
						wrongMethod = http.MethodPost
					}
					response := httptest.NewRecorder()
					handler.ServeHTTP(response, httptest.NewRequest(wrongMethod, requestPath, nil))
					if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != method {
						t.Fatalf("auth route returned %d, Allow %q", response.Code, response.Header().Get("Allow"))
					}
				default:
					_, pattern := mux.Handler(httptest.NewRequest(method, requestPath, nil))
					if want := method + " " + prefix + path; pattern != want {
						t.Fatalf("mux pattern = %q, want %q", pattern, want)
					}
				}
			})
		}
		if line == "components:" {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if operations == 0 {
		t.Fatal("no OpenAPI operations were checked")
	}
}

func TestDefaultMediaHandlersEnforceWireContract(t *testing.T) {
	t.Setenv("BLOB_READ_WRITE_TOKEN", "test-token")
	t.Setenv("BLOB_PUBLIC_HOST", "")
	p := setupPhase4(t)
	p.profiles("owner", "editor", "adder", "reader", "outsider")
	_, path := p.createSpace("owner")
	for _, user := range []string{"editor", "adder", "reader"} {
		p.joinReader(path, "owner", user)
	}
	p.expect("PATCH", path+"/members/editor", "owner", 200, memberPatch("1", false, false, true, false, false, false))
	p.expect("PATCH", path+"/members/adder", "owner", 200, memberPatch("1", false, true, false, false, false, false))
	for _, route := range []struct {
		method, suffix, payload, code string
		status                        int
	}{
		{"GET", "/search", "", "invalid_input", 422},
		{"GET", "/providers/ol/invalid", "", "invalid_input", 422},
		{"POST", "/covers/upload", "{}", "unsupported_media", 415},
		{"POST", "/covers/copy", `{"provider":"ol","cover_ref":"invalid"}`, "invalid_input", 422},
	} {
		t.Run(route.suffix, func(t *testing.T) {
			for _, user := range []string{"owner", "editor", "adder"} {
				failure(t, p.expect(route.method, path+route.suffix, user, route.status, route.payload), route.code)
			}
			failure(t, p.expect(route.method, path+route.suffix, "reader", 403, route.payload), "forbidden")
			failure(t, p.expect(route.method, path+route.suffix, "outsider", 404, route.payload), "unavailable")
		})
	}
}

func TestVerifierLoaderRetriesAfterFailure(t *testing.T) {
	var attempts atomic.Int32
	stub := verifyFunc(func(context.Context, string) (string, error) { return "reader", nil })
	loader := &verifierLoader{
		init: func() (auth.TokenVerifier, error) {
			if attempts.Add(1) == 1 {
				return nil, errors.New("transient cold-start failure")
			}
			return stub, nil
		},
	}

	if v, err := loader.get(); err == nil || v != nil {
		t.Fatalf("first get() = (%v, %v), want error", v, err)
	}

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, err := loader.get()
			if err != nil || v == nil {
				t.Errorf("retry get() = (%v, %v), want success", v, err)
			}
		}()
	}
	wg.Wait()

	if got := attempts.Load(); got != 2 {
		t.Fatalf("init attempts = %d, want 2 (1 failure + 1 cached success)", got)
	}
}

func TestPublicRoutesSupportHeadAndRejectDotSuffixes(t *testing.T) {
	database := new(db.DB)
	verifier := verifyFunc(func(context.Context, string) (string, error) {
		return "", httpx.Unauthenticated
	})
	handler := newHandlerWith(database, nil, verifier, Handlers{})
	nilDBHandler := newHandlerWith(nil, nil, verifier, Handlers{})

	// HEAD /api/v1/health returns 200 without a body.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodHead, "/api/v1/health", nil))
	if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Fatalf("HEAD /api/v1/health = %d body=%q, want 200 empty", rec.Code, rec.Body.String())
	}

	// HEAD on public portfolio/avatar routes does not fall through to protected 401.
	for _, path := range []string{
		"/api/v1/portfolios/ada-reader",
		"/api/v1/avatars/11111111-1111-4111-8111-111111111111",
	} {
		rec := httptest.NewRecorder()
		nilDBHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodHead, path, nil))
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("HEAD %s (nil db) = %d, want 503 (public route branch)", path, rec.Code)
		}
	}

	// Trailing /. and /.. return 404 JSON unavailable instead of ServeMux redirects.
	for _, path := range []string{
		"/api/v1/portfolios/ada-reader/.",
		"/api/v1/portfolios/ada-reader/..",
		"/api/v1/avatars/11111111-1111-4111-8111-111111111111/.",
		"/api/v1/avatars/11111111-1111-4111-8111-111111111111/..",
		"/api/v1/spaces/.",
		"/api/v1/spaces/..",
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), `"unavailable"`) {
			t.Fatalf("GET %s = %d %q, want 404 unavailable", path, rec.Code, rec.Body.String())
		}
	}

	// When proxy is nil, DB-only GET /api/v1/me proceeds to auth (401), while
	// POST /api/v1/me/sync and POST /api/v1/spaces/{id}/invites return 503.
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/v1/me", http.StatusUnauthorized},
		{http.MethodPost, "/api/v1/me/sync", http.StatusServiceUnavailable},
		{http.MethodPost, "/api/v1/spaces/11111111-1111-4111-8111-111111111111/invites", http.StatusServiceUnavailable},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.want {
			t.Fatalf("%s %s with nil proxy = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}

	// Custom ProvidersHandler also registers chapters/suggest.
	stub := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
	mux := protectedRoutes(database, nil, Handlers{ProvidersHandler: stub})
	_, pattern := mux.Handler(httptest.NewRequest(http.MethodGet, "/api/v1/spaces/fixture/chapters/suggest", nil))
	if want := "GET /api/v1/spaces/{spaceId}/chapters/suggest"; pattern != want {
		t.Fatalf("chapters/suggest pattern = %q, want %q", pattern, want)
	}
}

func TestHTTPXValidationErrorsAndLimits(t *testing.T) {
	if httpx.ValidText("\xff", 200) || httpx.ValidText("bad\xffutf8", 200) {
		t.Fatal("ValidText accepted invalid UTF-8 input")
	}
	if !httpx.ValidText("Dune", 200) {
		t.Fatal("ValidText rejected valid UTF-8 input")
	}

	// Postgres statement_timeout (57014) maps to 503 temporarily_unavailable.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/spaces", nil)
	rec := httptest.NewRecorder()
	httpx.WriteError(rec, req, &pgconn.PgError{Code: "57014", Message: "canceling statement due to statement timeout"})
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"temporarily_unavailable"`) {
		t.Fatalf("57014 WriteError = %d %s, want 503 temporarily_unavailable", rec.Code, rec.Body.String())
	}

	// DecodeJSONLimit formats the 413 message dynamically for the actual limit.
	for _, tc := range []struct {
		limit int64
		want  string
	}{
		{4 << 10, "The request exceeds 4 KiB."},
		{httpx.MaxBodyBytes, "The request exceeds 3 MiB."},
		{500, "The request exceeds 500 bytes."},
	} {
		body := strings.Repeat("a", int(tc.limit)+1)
		r := httptest.NewRequest(http.MethodPost, "/api/v1/test", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		var dst map[string]any
		err := httpx.DecodeJSONLimit(w, r, &dst, tc.limit)
		if err == nil {
			t.Fatalf("limit %d unexpectedly succeeded", tc.limit)
		}
		httpx.WriteError(w, r, err)
		var payload struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusRequestEntityTooLarge || payload.Error.Code != "too_large" || payload.Error.Message != tc.want {
			t.Fatalf("limit %d => %d %+v, want 413 too_large %q", tc.limit, w.Code, payload.Error, tc.want)
		}
	}
}
