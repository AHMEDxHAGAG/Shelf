package app

import (
	"bufio"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	migrations "github.com/AHMEDxHAGAG/Shelf/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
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
				case path == "/avatars/{avatarId}":
					_, pattern := publicRoutes(database).Handler(httptest.NewRequest(method, requestPath, nil))
					if pattern != method+" "+prefix+path {
						t.Fatalf("unexpected public avatar route %q", pattern)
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
	up, err := migrations.Migrations.ReadFile("migrations/0002_cover_attempts.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.database.Exec(t.Context(), string(up)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := p.database.Exec(context.Background(), "DROP TABLE shelf.cover_attempts"); err != nil {
			t.Error(err)
		}
	})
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
