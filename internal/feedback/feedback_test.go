package feedback

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

func testVerifier(sub string) auth.TokenVerifier {
	return verifierFunc(func(_ context.Context, _ string) (string, error) {
		return sub, nil
	})
}

type verifierFunc func(context.Context, string) (string, error)

func (f verifierFunc) Verify(ctx context.Context, raw string) (string, error) {
	return f(ctx, raw)
}

func makeHandler(svc *Service, sub string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/feedback", svc.HandleCreate)
	if sub == "" {
		return mux
	}
	return auth.Authenticate(testVerifier(sub), mux)
}

func postJSON(h http.Handler, body string, withAuth bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	if withAuth {
		req.Header.Set("Authorization", "Bearer test-token")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHandleCreateSuccessWithLabelCacheAndDiagnostics(t *testing.T) {
	var labelCalls atomic.Int32
	var createCalls atomic.Int32
	var lastAuth string
	var lastInput map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastAuth = r.Header.Get("Authorization")
		var body struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode linear request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(body.Query, "TeamLabels") {
			labelCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"team": map[string]any{
						"labels": map[string]any{
							"nodes": []map[string]string{
								{"id": "lbl-bug", "name": "Bug"},
								{"id": "lbl-feat", "name": "Feature"},
								{"id": "lbl-imp", "name": "Improvement"},
							},
						},
					},
				},
			})
			return
		}
		createCalls.Add(1)
		lastInput = body.Variables["input"].(map[string]any)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"issueCreate": map[string]any{
					"success": true,
					"issue": map[string]string{
						"id":         "iss-1",
						"identifier": "SHE-99",
						"url":        "https://linear.app/readonshelf/issue/SHE-99/test-feedback",
					},
				},
			},
		})
	}))
	defer server.Close()

	svc := NewWithLookup(
		Config{
			APIKey:    "lin_api_test_secret",
			TeamID:    "team-she-id",
			StateID:   "state-backlog-id",
			Endpoint:  server.URL,
			RateLimit: httpx.RateLimitRule{Name: "feedback_user", Limit: 5, Window: time.Minute},
		},
		server.Client(),
		httpx.NewRateLimiter(),
		func(_ context.Context, userID string) (ProfileInfo, error) {
			return ProfileInfo{
				UserID:      userID,
				DisplayName: "Reader\nOne",
				Handle:      "readerone",
			}, nil
		},
	)
	h := makeHandler(svc, "user-42")

	payload := `{
		"category": "bug",
		"title": "  Overlap\non desktop bar  ",
		"description": "The bottom walking bar overlaps the Open shelf prompt on 1280x720.",
		"include_diagnostics": true,
		"diagnostics": {
			"viewport": "1280x720",
			"camera_mode": "third-person",
			"graphics": "high",
			"view": "/library"
		}
	}`
	rec := postJSON(h, payload, true)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.Identifier != "SHE-99" || resp.Category != "bug" {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if lastAuth != "lin_api_test_secret" {
		t.Fatalf("unexpected authorization header: %q", lastAuth)
	}
	if lastInput["teamId"] != "team-she-id" || lastInput["stateId"] != "state-backlog-id" {
		t.Fatalf("unexpected team/state input: %+v", lastInput)
	}
	if lastInput["title"] != "Overlap on desktop bar" {
		t.Fatalf("title not sanitized: %q", lastInput["title"])
	}
	labels, _ := lastInput["labelIds"].([]any)
	if len(labels) != 1 || labels[0] != "lbl-bug" {
		t.Fatalf("expected bug label, got %+v", lastInput["labelIds"])
	}
	desc := lastInput["description"].(string)
	for _, want := range []string{"Reader One", "@readerone", "`user-42`", "`1280x720`", "`third-person`", "`high`", "`/library`"} {
		if !strings.Contains(desc, want) {
			t.Fatalf("description missing %q:\n%s", want, desc)
		}
	}

	// Second submission should reuse cached team labels.
	rec2 := postJSON(h, `{"category":"feature","title":"Add dark sepia","description":"Would love a gentle dark sepia theme for evening reading.","include_diagnostics":false,"diagnostics":{"viewport":"1280x720"}}`, true)
	if rec2.Code != http.StatusCreated {
		t.Fatalf("second status = %d, body = %s", rec2.Code, rec2.Body.String())
	}
	if labelCalls.Load() != 1 {
		t.Fatalf("expected 1 cached label lookup, got %d", labelCalls.Load())
	}
	if createCalls.Load() != 2 {
		t.Fatalf("expected 2 issue creates, got %d", createCalls.Load())
	}
	if strings.Contains(lastInput["description"].(string), "Client Diagnostics") {
		t.Fatalf("expected diagnostics omitted when include_diagnostics=false")
	}
}

func TestHandleCreateUnauthenticatedAndValidation(t *testing.T) {
	svc := NewWithLookup(
		Config{APIKey: "k", TeamID: "t"},
		http.DefaultClient,
		httpx.NewRateLimiter(),
		nil,
	)

	unauth := postJSON(makeHandler(svc, ""), `{"category":"bug","title":"Hi","description":"Too short"}`, false)
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauth status = %d, want 401", unauth.Code)
	}

	h := makeHandler(svc, "user-1")
	cases := []struct {
		name string
		body string
		want int
	}{
		{"invalid category", `{"category":"spam","title":"Valid title","description":"This description is long enough."}`, http.StatusUnprocessableEntity},
		{"short title", `{"category":"bug","title":"ab","description":"This description is long enough."}`, http.StatusUnprocessableEntity},
		{"short desc", `{"category":"bug","title":"Valid title","description":"short"}`, http.StatusUnprocessableEntity},
		{"bad viewport", `{"category":"ux","title":"Valid title","description":"This description is long enough.","include_diagnostics":true,"diagnostics":{"viewport":"secret=123"}}`, http.StatusUnprocessableEntity},
		{"bad view path", `{"category":"ux","title":"Valid title","description":"This description is long enough.","include_diagnostics":true,"diagnostics":{"view":"/library?token=abc"}}`, http.StatusUnprocessableEntity},
		{"unknown field", `{"category":"ux","title":"Valid title","description":"This description is long enough.","space_name":"Private"}`, http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := postJSON(h, tc.body, true)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func TestHandleCreateUnconfigured(t *testing.T) {
	svc := NewWithLookup(Config{}, http.DefaultClient, httpx.NewRateLimiter(), nil)
	h := makeHandler(svc, "user-1")
	rec := postJSON(h, `{"category":"bug","title":"Test bug report","description":"Something needs fixing in the desktop library layout."}`, true)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503; body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "temporarily_unavailable") || !strings.Contains(rec.Body.String(), "not configured") {
		t.Fatalf("expected temporarily_unavailable unconfigured error, got %s", rec.Body.String())
	}
}

func TestHandleCreateRateLimited(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{
				"issueCreate": map[string]any{
					"success": true,
					"issue": map[string]string{
						"id":         "iss-1",
						"identifier": "SHE-100",
						"url":        "https://linear.app/readonshelf/issue/SHE-100/test",
					},
				},
			},
		})
	}))
	defer server.Close()

	svc := NewWithLookup(
		Config{
			APIKey:             "k",
			TeamID:             "t",
			LabelBugID:         "lbl-explicit",
			Endpoint:           server.URL,
			RateLimit:          httpx.RateLimitRule{Name: "feedback_user", Limit: 1, Window: time.Minute},
		},
		server.Client(),
		httpx.NewRateLimiter(),
		nil,
	)
	h := makeHandler(svc, "user-rate")
	body := `{"category":"bug","title":"First report","description":"This is a valid first feedback report."}`
	if rec := postJSON(h, body, true); rec.Code != http.StatusCreated {
		t.Fatalf("first status = %d, want 201", rec.Code)
	}
	rec := postJSON(h, body, true)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("second status = %d, want 429; body = %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429")
	}
}

func TestHandleCreateUpstreamErrors(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"http 500", http.StatusInternalServerError, `{"error":"secret boom"}`},
		{"graphql error", http.StatusOK, `{"errors":[{"message":"unauthorized token lin_api_secret"}]}`},
		{"success false", http.StatusOK, `{"data":{"issueCreate":{"success":false,"issue":{"id":"","identifier":"","url":""}}}}`},
		{"bad url scheme", http.StatusOK, `{"data":{"issueCreate":{"success":true,"issue":{"id":"1","identifier":"SHE-1","url":"javascript:alert(1)"}}}}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			svc := NewWithLookup(
				Config{
					APIKey:         "lin_api_secret",
					TeamID:         "team-id",
					LabelFeatureID: "lbl-feat",
					Endpoint:       server.URL,
				},
				server.Client(),
				httpx.NewRateLimiter(),
				nil,
			)
			h := makeHandler(svc, "user-err")
			rec := postJSON(h, `{"category":"feature","title":"Upstream test","description":"Testing upstream failure handling safely."}`, true)
			if rec.Code != http.StatusBadGateway {
				t.Fatalf("status = %d, want 502; body = %s", rec.Code, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "lin_api_secret") || strings.Contains(rec.Body.String(), "secret boom") {
				t.Fatalf("response leaked internal upstream error: %s", rec.Body.String())
			}
		})
	}
}
