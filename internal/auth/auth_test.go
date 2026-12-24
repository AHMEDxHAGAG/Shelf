package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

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

func TestAppCallbackNormalizationAndValidation(t *testing.T) {
	const origin = "https://shelf.example"
	for _, tc := range []struct {
		name  string
		value string
		want  string
		ok    bool
	}{
		{"root", "/", origin + "/", true},
		{"origin root", origin, origin + "/", true},
		{"origin root with query", origin + "?tab=recent", origin + "/?tab=recent", true},
		{"login", "/login", origin + "/login", true},
		{"login trailing slash", "/login/", origin + "/login", true},
		{"join trailing slash", "/join/", origin + "/join", true},
		{"spaces trailing slash", "/spaces/", origin + "/spaces", true},
		{"profile", "/profile", origin + "/profile", true},
		{"profile trailing slash", "/profile/", origin + "/profile", true},
		{"profile absolute", origin + "/profile/", origin + "/profile", true},
		{"portfolio handle", "/u/ada-lovelace", origin + "/u/ada-lovelace", true},
		{"portfolio handle normalized", "/u/Ada_Lovelace/", origin + "/u/ada_lovelace", true},
		{"portfolio handle absolute", origin + "/u/Ada_123/?tab=notes", origin + "/u/ada_123?tab=notes", true},
		{"space deep link preserves case and query", "/spaces/AbC_123/?book=123", origin + "/spaces/AbC_123?book=123", true},
		{"space without trailing slash", "/spaces/abc-def?book=42", origin + "/spaces/abc-def?book=42", true},
		{"empty", "", "", false},
		{"cross origin", "https://another.example/profile", "", false},
		{"wrong scheme", "http://shelf.example/profile", "", false},
		{"explicit port mismatch", "https://shelf.example:443/profile", "", false},
		{"scheme relative", "//another.example/profile", "", false},
		{"scheme relative same host", "//shelf.example/profile", "", false},
		{"absolute double slash root", origin + "//", "", false},
		{"absolute double slash host", origin + "//another.example", "", false},
		{"backslash", `/\another.example`, "", false},
		{"backslash in segment", `/spaces/a\b`, "", false},
		{"fragment", "/profile#section", "", false},
		{"empty fragment", "/profile#", "", false},
		{"query and fragment", "/spaces/abc?book=1#top", "", false},
		{"userinfo", "https://user:pass@shelf.example/profile", "", false},
		{"opaque", "javascript:alert(1)", "", false},
		{"encoded path", "/%70rofile", "", false},
		{"encoded slash in space id", "/spaces/a%2fb", "", false},
		{"encoded traversal", "/spaces/%2e%2e", "", false},
		{"dot segment traversal", "/spaces/abc/../profile", "", false},
		{"dot segment handle", "/u/./alice", "", false},
		{"missing handle", "/u/", "", false},
		{"double slash handle", "/u//", "", false},
		{"double slash space", "/spaces//", "", false},
		{"double trailing slash space", "/spaces/abc//", "", false},
		{"double trailing slash profile", "/profile//", "", false},
		{"invalid handle char", "/u/alice.bob", "", false},
		{"extra handle segment", "/u/alice/books", "", false},
		{"invalid space char", "/spaces/abc.def", "", false},
		{"extra profile segment", "/profile/settings", "", false},
		{"unknown path", "/admin", "", false},
		{"non-root relative", "profile", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := appCallback(tc.value, origin)
			if ok != tc.ok || got != tc.want {
				t.Fatalf("appCallback(%q) = (%q, %v), want (%q, %v)", tc.value, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func TestProxySignInCallbackPaths(t *testing.T) {
	const origin = "https://shelf.example"
	var gotCallback string
	var calls atomic.Int32
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var payload signIn
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode payload: %v", err)
			return
		}
		gotCallback = payload.CallbackURL
		w.Header().Set("Location", "https://accounts.google.com/o/oauth2/v2/auth")
		w.WriteHeader(http.StatusFound)
	}))
	defer upstream.Close()
	base, err := BaseURL(upstream.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := NewProxy(base, origin, upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	handler := httpx.RequestID(proxy)

	for _, tc := range []struct {
		name     string
		callback string
		want     string
		status   int
	}{
		{"profile", "/profile", origin + "/profile", http.StatusFound},
		{"profile trailing slash", "/profile/", origin + "/profile", http.StatusFound},
		{"portfolio handle", "/u/Ada_1", origin + "/u/ada_1", http.StatusFound},
		{"portfolio handle trailing slash", "/u/Ada_1/", origin + "/u/ada_1", http.StatusFound},
		{"space trailing slash with query", "/spaces/abc/?book=123", origin + "/spaces/abc?book=123", http.StatusFound},
		{"unsafe double slash", "//evil.example/profile", "", http.StatusUnprocessableEntity},
		{"unsafe dot segment", "/spaces/abc/../profile", "", http.StatusUnprocessableEntity},
		{"unsafe handle dot", "/u/ada.lovelace", "", http.StatusUnprocessableEntity},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := calls.Load()
			gotCallback = ""
			body, err := json.Marshal(map[string]string{
				"provider":    "google",
				"callbackURL": tc.callback,
			})
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequest(http.MethodPost, "/api/auth/sign-in/social", strings.NewReader(string(body)))
			r.Host = "shelf.example"
			r.Header.Set("Origin", origin)
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("status %d, want %d (body: %s)", w.Code, tc.status, w.Body)
			}
			if tc.status == http.StatusFound {
				if calls.Load() != before+1 || gotCallback != tc.want {
					t.Fatalf("forwarded callback %q (calls delta %d), want %q", gotCallback, calls.Load()-before, tc.want)
				}
			} else if calls.Load() != before {
				t.Fatalf("rejected callback %q reached upstream", tc.callback)
			}
		})
	}
}

func testJWKJSON(kid string, pub ed25519.PublicKey) string {
	return fmt.Sprintf(`{"keys":[{"kid":%q,"kty":"OKP","crv":"Ed25519","alg":"EdDSA","x":%q}]}`,
		kid, base64.RawURLEncoding.EncodeToString(pub))
}

func signTestJWT(t *testing.T, iss, kid string, priv ed25519.PrivateKey) string {
	t.Helper()
	now := time.Now()
	token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{
		"iss": iss,
		"aud": iss,
		"sub": "reader",
		"exp": now.Add(15 * time.Minute).Unix(),
		"iat": now.Unix(),
	})
	token.Header["kid"] = kid
	signed, err := token.SignedString(priv)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func TestVerifyUnknownKIDRefreshExceeds25ms(t *testing.T) {
	pub1, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub2, priv2, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var rotated atomic.Bool
	var hits atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if rotated.Load() {
			time.Sleep(80 * time.Millisecond)
			fmt.Fprint(w, testJWKJSON("key-2", pub2))
			return
		}
		fmt.Fprint(w, testJWKJSON("key-1", pub1))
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
	rotated.Store(true)
	sub, err := verifier.Verify(t.Context(), signTestJWT(t, server.URL, "key-2", priv2))
	if err != nil || sub != "reader" || hits.Load() < 2 {
		t.Fatalf("got sub=%q err=%v hits=%d", sub, err, hits.Load())
	}
}

func TestVerifierColdStartFailureRecovers(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, testJWKJSON("key-1", pub))
	}))
	defer server.Close()
	base, err := BaseURL(server.URL + "/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewVerifier(t.Context(), base, server.Client()); err == nil {
		t.Fatal("expected cold-start JWKS failure to return error")
	}
	verifier, err := NewVerifier(t.Context(), base, server.Client())
	if err != nil {
		t.Fatalf("expected recovery on retry, got %v", err)
	}
	sub, err := verifier.Verify(t.Context(), signTestJWT(t, server.URL, "key-1", priv))
	if err != nil || sub != "reader" {
		t.Fatalf("got sub=%q err=%v", sub, err)
	}
}

func TestVerifyDistinguishesTransportErrorFromInvalidJWT(t *testing.T) {
	pub1, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	_, wrongPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var failJWKS atomic.Bool
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failJWKS.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, testJWKJSON("key-1", pub1))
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
	handler := httpx.RequestID(Authenticate(verifier, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	// Invalid signature on known kid -> 401 Unauthenticated.
	badSig := signTestJWT(t, server.URL, "key-1", wrongPriv)
	if _, err := verifier.Verify(t.Context(), badSig); !errors.Is(err, httpx.Unauthenticated) {
		t.Fatalf("bad signature err = %v, want Unauthenticated", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+badSig)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad signature HTTP status = %d, want 401", rec.Code)
	}

	// JWKS unavailable during unknown-kid refresh -> 503 Temporary.
	failJWKS.Store(true)
	unknownKID := signTestJWT(t, server.URL, "key-2", wrongPriv)
	if _, err := verifier.Verify(t.Context(), unknownKID); !errors.Is(err, httpx.Temporary) {
		t.Fatalf("JWKS outage err = %v, want Temporary", err)
	}
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req2.Header.Set("Authorization", "Bearer "+unknownKID)
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusServiceUnavailable {
		t.Fatalf("JWKS outage HTTP status = %d, want 503", rec2.Code)
	}

	// Separate verifier where JWKS responds 200 OK without the unknown kid -> 401 Unauthenticated.
	failJWKS.Store(false)
	healthyVerifier, err := NewVerifier(t.Context(), base, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := healthyVerifier.Verify(t.Context(), unknownKID); !errors.Is(err, httpx.Unauthenticated) {
		t.Fatalf("missing kid on healthy JWKS err = %v, want Unauthenticated", err)
	}
}

func TestSessionProfileNameNormalization(t *testing.T) {
	for _, tc := range []struct {
		name      string
		userName  string
		userEmail string
		want      string
	}{
		{"normal trimmed", "  Ada Lovelace  ", "ada@example.com", "Ada Lovelace"},
		{"blank falls back to email local", "", "ada@example.com", "ada"},
		{"whitespace falls back to email local", "   \t\n ", "grace@example.com", "grace"},
		{"nul stripped from name", "Ada\x00Lovelace", "ada@example.com", "AdaLovelace"},
		{"nul-only name falls back to cleaned email local", "\x00  \x00", "a\x00da@example.com", "ada"},
		{"blank name and email falls back to default", "", "", "Shelf reader"},
		{"blank name and email without at falls back to default", "   ", "not-an-email", "Shelf reader"},
		{"blank name and empty local part falls back to default", "", " @example.com", "Shelf reader"},
		{"over 120 multibyte runes truncated", strings.Repeat("é", 150), "ada@example.com", strings.Repeat("é", 120)},
		{"truncation trims trailing space", strings.Repeat("a", 119) + "   tail", "ada@example.com", strings.Repeat("a", 119)},
		{"over 120 rune email local truncated", "", strings.Repeat("é", 140) + "@example.com", strings.Repeat("é", 120)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"session": map[string]any{"userId": "user-1"},
					"user": map[string]any{
						"id":    "user-1",
						"name":  tc.userName,
						"email": tc.userEmail,
					},
				})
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
			req := httptest.NewRequest(http.MethodPost, "/api/v1/me/sync", nil)
			req.Host = "shelf.example"
			req.Header.Set("Origin", "https://shelf.example")
			req.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
			req = req.WithContext(context.WithValue(req.Context(), subjectKey{}, "user-1"))

			profile, err := proxy.sessionProfile(req)
			if err != nil {
				t.Fatalf("sessionProfile returned unexpected error: %v", err)
			}
			if profile.DisplayName != tc.want {
				t.Fatalf("DisplayName = %q (runes=%d), want %q (runes=%d)",
					profile.DisplayName, utf8.RuneCountInString(profile.DisplayName),
					tc.want, utf8.RuneCountInString(tc.want))
			}
			if !httpx.ValidText(profile.DisplayName, maxDisplayNameRunes) {
				t.Fatalf("DisplayName %q failed ValidText", profile.DisplayName)
			}
		})
	}
}

func TestSessionProfilePropagates429(t *testing.T) {
	for _, tc := range []struct {
		name       string
		retryAfter string
	}{
		{"with retry-after", "17"},
		{"without retry-after", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.retryAfter != "" {
					w.Header().Set("Retry-After", tc.retryAfter)
				}
				w.WriteHeader(http.StatusTooManyRequests)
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
			mux := http.NewServeMux()
			RegisterProfiles(mux, nil, proxy)
			req := httptest.NewRequest(http.MethodPost, "/api/v1/me/sync", nil)
			req.Host = "shelf.example"
			req.Header.Set("Origin", "https://shelf.example")
			req.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
			req = req.WithContext(context.WithValue(req.Context(), subjectKey{}, "user-1"))
			rec := httptest.NewRecorder()
			httpx.RequestID(mux).ServeHTTP(rec, req)
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("status = %d, want 429 (body: %s)", rec.Code, rec.Body)
			}
			if got := rec.Header().Get("Retry-After"); got != tc.retryAfter {
				t.Fatalf("Retry-After = %q, want %q", got, tc.retryAfter)
			}
			if !strings.Contains(rec.Body.String(), `"code":"rate_limited"`) {
				t.Fatalf("body = %s, want code rate_limited", rec.Body)
			}
		})
	}
}

func TestProxyAllowedOriginsCanonicalAndEmptySegments(t *testing.T) {
	base, err := BaseURL("https://auth.example/neondb/auth")
	if err != nil {
		t.Fatal(err)
	}
	client := UpstreamClient()

	for _, raw := range []string{"", "   ", ",", ", , "} {
		if _, err := NewProxy(base, raw, client); err == nil {
			t.Errorf("NewProxy(%q) succeeded, want error", raw)
		}
	}
	if _, err := NewProxy(base, "https://Localhost:3000, http://localhost:3000", client); err == nil {
		t.Error("expected conflicting schemes error for mixed-case host")
	}

	proxy, err := NewProxy(base, " HTTPS://Shelf.Example , , https://shelf.example , https://Other.Example:8443 , http://LOCALHOST:3000 ,", client)
	if err != nil {
		t.Fatalf("NewProxy failed: %v", err)
	}
	for _, tc := range []struct {
		host string
		want string
	}{
		{"shelf.example", "https://shelf.example"},
		{"SHELF.EXAMPLE", "https://shelf.example"},
		{"other.example:8443", "https://other.example:8443"},
		{"localhost:3000", "http://localhost:3000"},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/auth/get-session", nil)
		req.Host = tc.host
		if got := proxy.Origin(req); got != tc.want {
			t.Errorf("Origin(host=%q) = %q, want %q", tc.host, got, tc.want)
		}
	}
}

func TestProxyBodylessAuthRoutes(t *testing.T) {
	var lastBody string
	var lastContentType string
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read upstream body: %v", err)
		}
		lastBody = string(data)
		lastContentType = r.Header.Get("Content-Type")
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"ok":true}`)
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
		name            string
		method          string
		path            string
		body            string
		contentLength   int64
		chunked         bool
		contentType     string
		wantStatus      int
		wantBody        string
		wantContentType string
	}{
		{"sign-out http2 unknown length empty", http.MethodPost, "/api/auth/sign-out", "", -1, false, "", http.StatusOK, "", ""},
		{"sign-out chunked empty", http.MethodPost, "/api/auth/sign-out", "", -1, true, "application/json", http.StatusOK, "", ""},
		{"sign-out empty json", http.MethodPost, "/api/auth/sign-out", "{}", 2, false, "application/json", http.StatusOK, "{}", "application/json"},
		{"sign-out spaced empty json", http.MethodPost, "/api/auth/sign-out", " { \n } ", -1, false, "", http.StatusOK, "{ \n }", "application/json"},
		{"sign-out non-empty json rejected", http.MethodPost, "/api/auth/sign-out", `{"all":true}`, 12, false, "application/json", http.StatusBadRequest, "", ""},
		{"sign-out null rejected", http.MethodPost, "/api/auth/sign-out", "null", 4, false, "application/json", http.StatusBadRequest, "", ""},
		{"sign-out oversized whitespace rejected", http.MethodPost, "/api/auth/sign-out", strings.Repeat(" ", 1025), -1, false, "", http.StatusBadRequest, "", ""},
		{"get-session unknown length empty", http.MethodGet, "/api/auth/get-session", "", -1, false, "", http.StatusOK, "", ""},
		{"token unknown length empty", http.MethodGet, "/api/auth/token", "", -1, false, "", http.StatusOK, "", ""},
		{"token empty json rejected", http.MethodGet, "/api/auth/token", "{}", 2, false, "application/json", http.StatusBadRequest, "", ""},
		{"get-session body rejected", http.MethodGet, "/api/auth/get-session", "x", -1, true, "", http.StatusBadRequest, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lastBody = "sentinel"
			lastContentType = "sentinel"
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Host = "shelf.example"
			req.ContentLength = tc.contentLength
			if tc.chunked {
				req.TransferEncoding = []string{"chunked"}
			}
			if tc.contentType != "" {
				req.Header.Set("Content-Type", tc.contentType)
			}
			req.Header.Set("Origin", "https://shelf.example")
			req.Header.Set("Cookie", "__Secure-neon-auth.session_token=fixture")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (body: %s)", rec.Code, tc.wantStatus, rec.Body)
			}
			if tc.wantStatus == http.StatusOK {
				if lastBody != tc.wantBody || lastContentType != tc.wantContentType {
					t.Fatalf("upstream got body=%q content-type=%q, want body=%q content-type=%q",
						lastBody, lastContentType, tc.wantBody, tc.wantContentType)
				}
			}
		})
	}
}
