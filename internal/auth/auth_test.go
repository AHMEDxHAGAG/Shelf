package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/golang-jwt/jwt/v5"
)

func TestProxyAllowlistAndCookieRewrite(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-Forwarded-Host") != "" ||
			r.Header.Get("X-Remove") != "" || r.Header.Get("Origin") != "https://shelf.example" ||
			r.Header.Get(middlewareHeader) != "true" {
			t.Error("unexpected upstream headers")
		}
		for _, c := range r.Cookies() {
			if c.Name != "__Secure-neon-auth.session_challenge" && c.Name != "__Secure-neon-auth.session_token" {
				t.Errorf("unexpected upstream cookie: %s", c.Name)
			}
		}
		w.Header().Set("Cache-Control", "public")
		w.Header().Add("Cache-Control", "max-age=300")
		w.Header().Set("Referrer-Policy", "unsafe-url")
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/neondb/auth/get-session":
			if got := r.URL.Query().Get("neon_auth_session_verifier"); got != "single+use" {
				t.Errorf("verifier = %q", got)
			}
			w.Header().Add("Set-Cookie", "__Secure-neon-auth.session_token=opaque; Domain=auth.example; Path=/neondb/auth; Secure; HttpOnly; SameSite=None; Partitioned")
			w.Header().Add("Set-Cookie", "__Host-neon-auth.session_data.0=chunk; Domain=auth.example; Path=/neondb/auth; Secure; HttpOnly; SameSite=Lax; Max-Age=0")
			w.Header().Add("Set-Cookie", "unrelated=skip; Path=/")
			fmt.Fprint(w, "null")
		case "/neondb/auth/sign-in/social":
			var payload signIn
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.CallbackURL != "https://shelf.example/spaces" {
				t.Errorf("unexpected sign-in payload: %+v (%v)", payload, err)
			}
			if payload.DisableRedirect != nil && *payload.DisableRedirect {
				w.Header().Add("Set-Cookie", "__Secure-neon-auth.session_challange=legacy; Path=/; HttpOnly; Secure; Partitioned")
				fmt.Fprintf(w, `{"redirect":false,"url":%q}`, "https://"+r.Host+"/neondb/auth/sign-in/social/init?flow=opaque")
				return
			}
			w.Header().Set("Location", "https://accounts.google.com/o/oauth2/v2/auth")
			w.WriteHeader(http.StatusFound)
		case "/neondb/auth/token":
			fmt.Fprint(w, `{"token":"fixture-token"}`)
		case "/neondb/auth/sign-out":
			fmt.Fprint(w, `{"success":true}`)
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	base, err := BaseURL(upstream.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := NewProxy(base, "https://shelf.example", upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	handler := httpx.RequestID(proxy)
	for _, tc := range []struct {
		name, method, path, origin, body string
		status                           int
	}{
		{"callback", "GET", "/api/auth/callback/google", "", "", 404},
		{"encoded path", "GET", "/api/auth/%74oken", "", "", 404},
		{"email", "POST", "/api/auth/sign-in/email", "https://shelf.example", "", 404},
		{"method", "DELETE", "/api/auth/token", "", "", 405},
		{"empty origin", "POST", "/api/auth/sign-out", "", "", 403},
		{"cross origin", "POST", "/api/auth/sign-out", "https://another.example", "", 403},
		{"social provider", "POST", "/api/auth/sign-in/social", "https://shelf.example", `{"provider":"github","callbackURL":"/"}`, 422},
		{"external callback", "POST", "/api/auth/sign-in/social", "https://shelf.example", `{"provider":"google","callbackURL":"https://another.example/"}`, 422},
		{"unknown JSON field", "POST", "/api/auth/sign-in/social", "https://shelf.example", `{"provider":"google","callbackURL":"/","idToken":{}}`, 400},
		{"unknown query", "GET", "/api/auth/token?anything=1", "", "", 400},
		{"duplicate verifier", "GET", "/api/auth/get-session?neon_auth_session_verifier=x&neon_auth_session_verifier=y", "", "", 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			r.Host = "shelf.example"
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tc.status || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status %d, response %s", w.Code, w.Body)
			}
		})
	}
	for _, tc := range []struct{ host, fetchSite string }{
		{"other.example", "same-origin"},
		{"shelf.example", "cross-site"},
	} {
		r := httptest.NewRequest("POST", "/api/auth/sign-out", nil)
		r.Host = tc.host
		r.Header.Set("Origin", "https://shelf.example")
		r.Header.Set("Sec-Fetch-Site", tc.fetchSite)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatalf("expected origin denial for %+v, got %d", tc, w.Code)
		}
	}
	if got := calls.Load(); got != 0 {
		t.Fatalf("rejected requests reached upstream %d time(s)", got)
	}

	r := httptest.NewRequest("GET", "/api/auth/get-session?neon_auth_session_verifier=single%2Buse", nil)
	r.Host = "shelf.example"
	r.Header.Set("Authorization", "Bearer local-only")
	r.Header.Set("X-Forwarded-Host", "untrusted.example")
	r.Header.Set("Connection", "X-Remove")
	r.Header.Set("X-Remove", "hop-by-hop")
	r.Header.Set("Cookie", "__Secure-neon-auth.session_challenge=opaque; unrelated=skip")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 200 || !slices.Equal(w.Header().Values("Cache-Control"), []string{"no-store"}) ||
		!slices.Equal(w.Header().Values("Referrer-Policy"), []string{"no-referrer"}) {
		t.Fatalf("status %d, response %s", w.Code, w.Body)
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("expected only auth cookies, got %v", cookies)
	}
	for i, cookie := range cookies {
		if cookie.Domain != "" || cookie.Path != "/" || !cookie.Secure || !cookie.HttpOnly || cookie.Partitioned ||
			i == 0 && cookie.SameSite != http.SameSiteNoneMode ||
			i == 1 && (cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != -1) {
			t.Errorf("unexpected cookie attributes: %v", cookie)
		}
	}

	r = httptest.NewRequest("POST", "/api/auth/sign-in/social", strings.NewReader(`{"provider":"google","callbackURL":"/spaces"}`))
	r.Host = "shelf.example"
	r.Header.Set("Origin", "https://shelf.example")
	r.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 302 || w.Header().Get("Location") != "https://accounts.google.com/o/oauth2/v2/auth" || calls.Load() != 2 {
		t.Fatalf("expected unfollowed Google redirect, got %d, %s", w.Code, w.Body)
	}

	r = httptest.NewRequest("POST", "/api/auth/sign-in/social", strings.NewReader(
		`{"provider":"google","callbackURL":"/spaces","disableRedirect":true}`))
	r.Host = "shelf.example"
	r.Header.Set("Origin", "https://shelf.example")
	r.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	cookies = w.Result().Cookies()
	if w.Code != 200 || !strings.Contains(w.Body.String(), "/neondb/auth/sign-in/social/init") ||
		len(cookies) != 1 || cookies[0].Name != "__Secure-neon-auth.session_challange" || cookies[0].Partitioned {
		t.Fatalf("expected Neon initializer and first-party challenge, got %d, %s", w.Code, w.Body)
	}

	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/auth/token", `{"token":"fixture-token"}`},
		{http.MethodPost, "/api/auth/sign-out", `{"success":true}`},
	} {
		r := httptest.NewRequest(tc.method, tc.path, nil)
		r.Host = "shelf.example"
		r.Header.Set("Origin", "https://shelf.example")
		r.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusOK || w.Body.String() != tc.body || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: got %d %s", tc.path, w.Code, w.Body)
		}
	}

}

func TestVerifyEdDSAJWKS(t *testing.T) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/neondb/auth/.well-known/jwks.json" {
			t.Errorf("unexpected JWKS path %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"keys":[{"kid":"test-key","kty":"OKP","crv":"Ed25519","alg":"EdDSA","x":%q}]}`,
			base64.RawURLEncoding.EncodeToString(public))
	}))
	defer server.Close()
	base, err := BaseURL(server.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := NewVerifier(t.Context(), base, server.Client())
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now()
	for _, tc := range []struct {
		name    string
		change  func(jwt.MapClaims)
		invalid bool
	}{
		{name: "valid"},
		{name: "issuer with path", change: func(c jwt.MapClaims) { c["iss"] = server.URL + "/neondb/auth" }, invalid: true},
		{name: "wrong audience", change: func(c jwt.MapClaims) { c["aud"] = "https://another.example" }, invalid: true},
		{name: "extra audience", change: func(c jwt.MapClaims) { c["aud"] = []string{server.URL, "https://another.example"} }, invalid: true},
		{name: "missing subject", change: func(c jwt.MapClaims) { delete(c, "sub") }, invalid: true},
		{name: "missing expiry", change: func(c jwt.MapClaims) { delete(c, "exp") }, invalid: true},
		{name: "missing issue time", change: func(c jwt.MapClaims) { delete(c, "iat") }, invalid: true},
		{name: "expired", change: func(c jwt.MapClaims) { c["exp"] = now.Add(-time.Minute).Unix() }, invalid: true},
		{name: "banned", change: func(c jwt.MapClaims) { c["banned"] = true }, invalid: true},
		{name: "wrong signing method", invalid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := jwt.MapClaims{"iss": server.URL, "aud": server.URL, "sub": "reader",
				"exp": now.Add(15 * time.Minute).Unix(), "iat": now.Unix()}
			if tc.change != nil {
				tc.change(values)
			}
			signer := jwt.SigningMethod(jwt.SigningMethodEdDSA)
			key := any(private)
			if tc.name == "wrong signing method" {
				signer = jwt.SigningMethodHS256
				key = []byte("unit-test key")
			}
			token := jwt.NewWithClaims(signer, values)
			token.Header["kid"] = "test-key"
			signed, err := token.SignedString(key)
			if err != nil {
				t.Fatal(err)
			}
			sub, err := verifier.Verify(t.Context(), signed)
			if tc.invalid && (err == nil || sub != "") || !tc.invalid && (err != nil || sub != "reader") {
				t.Fatalf("got subject %q and error %v", sub, err)
			}
		})
	}
}
