package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

func TestPanicRecoveryReturnsJSON500WithRequestIDAndLogs(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	handler := httpx.RequestID(recoverMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panic("boom secret internal detail")
	})))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/spaces", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("panic status = %d, want 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "boom secret") {
		t.Fatalf("panic response leaked internal detail: %s", rec.Body)
	}
	var payload struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"request_id"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("panic response not valid JSON: %v (%s)", err, rec.Body)
	}
	headerID := rec.Header().Get("X-Request-ID")
	if payload.Error.Code != "internal_error" || headerID == "" || payload.Error.RequestID != headerID {
		t.Fatalf("panic payload mismatch: header=%q payload=%+v", headerID, payload.Error)
	}
	logged := logs.String()
	if !strings.Contains(logged, headerID) || !strings.Contains(logged, "boom secret internal detail") || !strings.Contains(logged, `"level":"ERROR"`) {
		t.Fatalf("panic log missing expected structured fields: %s", logged)
	}
}

func TestWriteErrorLogsUnexpected500WithoutLeakingDetails(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	handler := httpx.RequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, r, errors.New("pq: password authentication failed for supersecret"))
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/me", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "supersecret") || strings.Contains(rec.Body.String(), "password") {
		t.Fatalf("response leaked internal error text: %s", rec.Body)
	}
	headerID := rec.Header().Get("X-Request-ID")
	logged := logs.String()
	if !strings.Contains(logged, headerID) || !strings.Contains(logged, "supersecret") || !strings.Contains(logged, `"msg":"unexpected server error"`) {
		t.Fatalf("500 log missing request_id or error detail: %s", logged)
	}
}

func TestReadyEndpointChecksDBReachability(t *testing.T) {
	verifier := verifyFunc(func(context.Context, string) (string, error) {
		return "", httpx.Unauthenticated
	})

	for _, tc := range []struct {
		name string
		db   *db.DB
	}{
		{"nil db", nil},
		{"empty pool", new(db.DB)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newHandlerWith(tc.db, nil, verifier, Handlers{})
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/ready", nil))
			if rec.Code != http.StatusServiceUnavailable || strings.TrimSpace(rec.Body.String()) != `{"status":"unavailable"}` {
				t.Fatalf("GET /ready = %d %s", rec.Code, rec.Body)
			}
			head := httptest.NewRecorder()
			h.ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/api/v1/ready", nil))
			if head.Code != http.StatusServiceUnavailable || head.Body.Len() != 0 {
				t.Fatalf("HEAD /ready = %d body=%q", head.Code, head.Body.String())
			}
		})
	}

	dsn := os.Getenv("SHELF_TEST_DATABASE_URL")
	if dsn == "" {
		return
	}
	database, err := db.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	h := newHandlerWith(database, nil, verifier, Handlers{})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/ready", nil))
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"status":"ok"}` {
		t.Fatalf("live GET /ready = %d %s", rec.Code, rec.Body)
	}
	head := httptest.NewRecorder()
	h.ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/api/v1/ready", nil))
	if head.Code != http.StatusOK || head.Body.Len() != 0 {
		t.Fatalf("live HEAD /ready = %d body=%q", head.Code, head.Body.String())
	}
}

func TestRateLimitingCoversKeyRoutesAndReturns429(t *testing.T) {
	verifier := verifyFunc(func(context.Context, string) (string, error) {
		return "", httpx.Unauthenticated
	})
	rlCfg := RateLimitConfig{
		AuthProxy:      httpx.RateLimitRule{Name: "auth_proxy", Limit: 1, Window: time.Minute},
		InvitePreview:  httpx.RateLimitRule{Name: "invite_preview", Limit: 1, Window: time.Minute},
		InviteAccept:   httpx.RateLimitRule{Name: "invite_accept", Limit: 1, Window: time.Minute},
		PublicRead:     httpx.RateLimitRule{Name: "public_read", Limit: 1, Window: time.Minute},
		ChapterSuggest: httpx.RateLimitRule{Name: "chapter_suggest", Limit: 1, Window: time.Minute},
		ProviderSearch: httpx.RateLimitRule{Name: "provider_search", Limit: 1, Window: time.Minute},
		HeavyMutation:  httpx.RateLimitRule{Name: "heavy_mutation", Limit: 1, Window: time.Minute},
		PdfRange:       httpx.RateLimitRule{Name: "pdf_range", Limit: 1, Window: time.Minute},
		PdfAnnotations: httpx.RateLimitRule{Name: "pdf_annotations", Limit: 1, Window: time.Minute},
	}
	h := newHandlerWith(nil, nil, verifier, Handlers{RateLimits: &rlCfg})

	routes := []struct {
		name, method, path string
	}{
		{"auth-proxy", http.MethodGet, "/api/auth/get-session"},
		{"invite-preview", http.MethodPost, "/api/v1/invites/preview"},
		{"invite-accept", http.MethodPost, "/api/v1/invites/accept"},
		{"public-portfolio", http.MethodGet, "/api/v1/portfolios/ada"},
		{"chapter-suggest", http.MethodGet, "/api/v1/spaces/11111111-1111-4111-8111-111111111111/chapters/suggest"},
		{"provider-search", http.MethodGet, "/api/v1/spaces/11111111-1111-4111-8111-111111111111/search"},
		{"heavy-mutation-cover", http.MethodPost, "/api/v1/spaces/11111111-1111-4111-8111-111111111111/covers/upload"},
		{"heavy-mutation-account-delete", http.MethodDelete, "/api/v1/me"},
		{"pdf-range", http.MethodGet, "/api/v1/spaces/s/books/b/editions/e/pdf/content"},
		{"pdf-annotations", http.MethodPut, "/api/v1/spaces/s/books/b/editions/e/pdf/annotations"},
	}

	for i, tc := range routes {
		t.Run(tc.name, func(t *testing.T) {
			ip := "203.0.113." + strconv.Itoa(i+10)
			send := func(clientIP string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(tc.method, tc.path, nil)
				req.Header.Set("X-Forwarded-For", clientIP+", 10.0.0.1")
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				return rec
			}
			first := send(ip)
			if first.Code == http.StatusTooManyRequests {
				t.Fatalf("first request was unexpectedly rate limited: %d %s", first.Code, first.Body)
			}
			second := send(ip)
			if second.Code != http.StatusTooManyRequests || second.Header().Get("Retry-After") == "" ||
				!strings.Contains(second.Body.String(), `"code":"rate_limited"`) {
				t.Fatalf("second request = %d Retry-After=%q body=%s, want 429 rate_limited",
					second.Code, second.Header().Get("Retry-After"), second.Body)
			}
			// A different client IP gets its own bucket.
			other := send("198.51.100." + strconv.Itoa(i+10))
			if other.Code == http.StatusTooManyRequests {
				t.Fatalf("different IP was rate limited: %d %s", other.Code, other.Body)
			}
		})
	}

	// /health and /ready remain exempt even under tight limits.
	for range 5 {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set("X-Forwarded-For", "203.0.113.10")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("/health should never be rate limited: %d %s", rec.Code, rec.Body)
		}
		reqReady := httptest.NewRequest(http.MethodGet, "/api/v1/ready", nil)
		reqReady.Header.Set("X-Forwarded-For", "203.0.113.10")
		recReady := httptest.NewRecorder()
		h.ServeHTTP(recReady, reqReady)
		if recReady.Code == http.StatusTooManyRequests {
			t.Fatalf("/ready should never be rate limited: %d %s", recReady.Code, recReady.Body)
		}
	}
}

func TestPDFRateBudgetsAreIndependent(t *testing.T) {
	cfg := DefaultRateLimitConfig()
	rangeRule, ok := matchRateLimitRule(cfg, httptest.NewRequest(http.MethodGet, "/api/v1/spaces/s/books/b/editions/e/pdf/content?pdf_id=p", nil))
	if !ok {
		t.Fatal("missing PDF range budget")
	}
	annotationRule, ok := matchRateLimitRule(cfg, httptest.NewRequest(http.MethodPut, "/api/v1/spaces/s/books/b/editions/e/pdf/annotations", nil))
	if !ok {
		t.Fatal("missing annotation budget")
	}
	if rangeRule.Limit <= annotationRule.Limit {
		t.Fatal("range reads must have a larger budget than annotation writes")
	}
	limiter := httpx.NewRateLimiter()
	for range rangeRule.Limit {
		if allowed, _ := limiter.Allow(rangeRule, "same-client"); !allowed {
			t.Fatal("range bucket exhausted early")
		}
	}
	if allowed, _ := limiter.Allow(rangeRule, "same-client"); allowed {
		t.Fatal("range budget was not enforced")
	}
	for _, rule := range []httpx.RateLimitRule{annotationRule, cfg.AuthProxy, cfg.HeavyMutation} {
		if allowed, _ := limiter.Allow(rule, "same-client"); !allowed {
			t.Fatalf("range reads consumed %s budget", rule.Name)
		}
	}
}
