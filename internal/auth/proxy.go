package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
)

const (
	upstreamTimeout  = 8 * time.Second
	middlewareHeader = "X-Neon-Auth-Middleware"
)

type Proxy struct {
	base    *url.URL
	origins map[string]string
	client  *http.Client
	handler *httputil.ReverseProxy
}

func BaseURL(value string) (*url.URL, error) {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" {
		return nil, errors.New("invalid NEON_AUTH_BASE_URL")
	}
	return u, nil
}

func UpstreamClient() *http.Client {
	return &http.Client{
		Transport: http.DefaultTransport,
		Timeout:   upstreamTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func NewProxy(base *url.URL, allowedOrigins string, client *http.Client) (*Proxy, error) {
	proxy := &Proxy{base: base, client: client, origins: make(map[string]string)}
	for _, entry := range strings.Split(allowedOrigins, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		u, err := url.Parse(entry)
		if err != nil || u.Hostname() == "" || strings.Contains(u.Host, "*") ||
			!strings.EqualFold(entry, u.Scheme+"://"+u.Host) ||
			(u.Scheme != "https" && (u.Scheme != "http" || !loopbackHost(strings.ToLower(u.Hostname())))) {
			return nil, errors.New("ALLOWED_ORIGINS must contain exact HTTPS origins or HTTP loopback origins")
		}
		host := strings.ToLower(u.Host)
		canonical := u.Scheme + "://" + host
		if prior := proxy.origins[host]; prior != "" && prior != canonical {
			return nil, errors.New("ALLOWED_ORIGINS contains conflicting schemes for a host")
		}
		proxy.origins[host] = canonical
	}
	if len(proxy.origins) == 0 {
		return nil, errors.New("ALLOWED_ORIGINS must contain at least one origin")
	}
	proxy.handler = &httputil.ReverseProxy{
		Transport: client.Transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			upstream := base.JoinPath(strings.TrimPrefix(r.In.URL.Path, "/api/auth/"))
			upstream.RawQuery = r.In.URL.RawQuery
			r.Out.URL = upstream
			r.Out.Host = base.Host
			headers := make(http.Header)
			for _, name := range []string{"Accept", "Content-Type"} {
				// ReverseProxy has already removed hop-by-hop fields named in Connection.
				if values := r.Out.Header.Values(name); len(values) > 0 {
					headers[name] = values
				}
			}
			headers.Set("Origin", proxy.origins[strings.ToLower(r.In.Host)])
			headers.Set(middlewareHeader, "true")
			copyCookies(headers, r.Out)
			r.Out.Header = headers
		},
		ModifyResponse: proxy.modifyResponse,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, _ error) {
			httpx.WriteError(w, r, httpx.ProviderFailure)
		},
	}
	return proxy, nil
}

func loopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func (p *Proxy) Origin(r *http.Request) string {
	return p.origins[strings.ToLower(r.Host)]
}

func (p *Proxy) checkOrigin(r *http.Request) (string, error) {
	origin := p.Origin(r)
	if origin == "" {
		return "", httpx.Forbidden
	}
	values := r.Header.Values("Origin")
	if len(values) > 1 || len(values) == 1 && values[0] != origin ||
		r.Method == http.MethodPost && len(values) == 0 ||
		strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
		return "", httpx.Forbidden
	}
	return origin, nil
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.URL.RawPath != "" || r.URL.IsAbs() || r.URL.EscapedPath() != r.URL.Path {
		httpx.WriteError(w, r, httpx.Unavailable)
		return
	}

	var method string
	switch r.URL.Path {
	case "/api/auth/sign-in/social", "/api/auth/sign-out":
		method = http.MethodPost
	case "/api/auth/get-session", "/api/auth/token":
		method = http.MethodGet
	default:
		httpx.WriteError(w, r, httpx.Unavailable)
		return
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		httpx.WriteError(w, r, &httpx.Error{Status: 405, Code: "malformed", Message: "The request method is not allowed."})
		return
	}
	origin, err := p.checkOrigin(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || r.URL.RawQuery != "" && !validSessionQuery(r.URL.Path, query) {
		httpx.WriteError(w, r, httpx.Malformed)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), upstreamTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	switch r.URL.Path {
	case "/api/auth/sign-in/social":
		if err := prepareSignIn(w, r, origin); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	case "/api/auth/sign-out":
		if err := prepareEmptyAuthBody(w, r, true); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	default:
		if err := prepareEmptyAuthBody(w, r, false); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	if policy.Permission(r.Method+" "+r.URL.Path) == "session" && !hasSessionToken(r) {
		httpx.WriteError(w, r, httpx.Unauthenticated)
		return
	}
	// Never forward a caller's scheme, forwarding metadata, or upstream credentials.
	p.handler.ServeHTTP(proxyWriter{w}, r)
}

type proxyWriter struct{ http.ResponseWriter }

func (w proxyWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w proxyWriter) WriteHeader(status int) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.ResponseWriter.WriteHeader(status)
}

func prepareEmptyAuthBody(w http.ResponseWriter, r *http.Request, allowEmptyJSON bool) error {
	if r.Body == nil || r.Body == http.NoBody {
		r.ContentLength = 0
		r.TransferEncoding = nil
		return nil
	}
	const maxEmptyAuthBody = 1024
	if r.ContentLength > maxEmptyAuthBody {
		return httpx.Malformed
	}
	origBody := r.Body
	data, err := io.ReadAll(http.MaxBytesReader(w, origBody, maxEmptyAuthBody))
	_ = origBody.Close()
	if err != nil {
		return httpx.Malformed
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		r.Body = http.NoBody
		r.ContentLength = 0
		r.TransferEncoding = nil
		r.Header.Del("Content-Type")
		return nil
	}
	if allowEmptyJSON && isEmptyJSONObject(trimmed) {
		r.Body = io.NopCloser(bytes.NewReader(trimmed))
		r.ContentLength = int64(len(trimmed))
		r.TransferEncoding = nil
		r.Header.Set("Content-Type", "application/json")
		return nil
	}
	return httpx.Malformed
}

func isEmptyJSONObject(data []byte) bool {
	return len(data) >= 2 && data[0] == '{' && data[len(data)-1] == '}' &&
		len(bytes.TrimSpace(data[1:len(data)-1])) == 0
}

func hasSessionToken(r *http.Request) bool {
	for _, cookie := range r.Cookies() {
		if cookie.Value != "" && isAuthCookie(cookie.Name) && strings.Contains(cookie.Name, ".session_token") {
			return true
		}
	}
	return false
}

func validSessionQuery(path string, query url.Values) bool {
	verifiers := query["neon_auth_session_verifier"]
	return path == "/api/auth/get-session" && len(query) == 1 &&
		len(verifiers) == 1 && len(verifiers[0]) > 0 && len(verifiers[0]) <= 4096
}

type signIn struct {
	Provider         string  `json:"provider"`
	CallbackURL      string  `json:"callbackURL"`
	ErrorCallbackURL *string `json:"errorCallbackURL,omitempty"`
	DisableRedirect  *bool   `json:"disableRedirect,omitempty"`
}

func prepareSignIn(w http.ResponseWriter, r *http.Request, origin string) error {
	var input signIn
	if err := httpx.DecodeJSON(w, r, &input); err != nil {
		return err
	}
	callback, ok := appCallback(input.CallbackURL, origin)
	if input.Provider != "google" {
		return httpx.Invalid("provider")
	}
	if !ok {
		return httpx.Invalid("callbackURL")
	}
	input.CallbackURL = callback
	if input.ErrorCallbackURL != nil {
		value, ok := appCallback(*input.ErrorCallbackURL, origin)
		if !ok {
			return httpx.Invalid("errorCallbackURL")
		}
		input.ErrorCallbackURL = &value
	}
	data, err := json.Marshal(input)
	if err != nil {
		return err
	}
	r.Body = io.NopCloser(bytes.NewReader(data))
	r.ContentLength = int64(len(data))
	r.TransferEncoding = nil
	r.Header.Set("Content-Type", "application/json")
	return nil
}

func appCallback(value, origin string) (string, bool) {
	u, err := url.Parse(value)
	if err != nil || value == "" || u.User != nil || u.Opaque != "" || u.RawPath != "" ||
		u.Fragment != "" || strings.Contains(value, "#") || strings.Contains(value, "\\") {
		return "", false
	}
	if u.IsAbs() {
		if u.Scheme+"://"+u.Host != origin {
			return "", false
		}
	} else if u.Host != "" || !strings.HasPrefix(value, "/") || strings.HasPrefix(value, "//") {
		return "", false
	}
	if strings.HasPrefix(u.Path, "//") {
		return "", false
	}
	path := u.Path
	if path == "" {
		path = "/"
	} else if len(path) > 1 {
		path = strings.TrimSuffix(path, "/")
	}
	switch path {
	case "/", "/login", "/join", "/spaces", "/profile":
	default:
		if id, ok := strings.CutPrefix(path, "/spaces/"); ok {
			if !callbackSegment(id) {
				return "", false
			}
		} else if handle, ok := strings.CutPrefix(path, "/u/"); ok {
			if !callbackSegment(handle) {
				return "", false
			}
			path = "/u/" + strings.ToLower(handle)
		} else {
			return "", false
		}
	}
	if u.RawQuery != "" {
		return origin + path + "?" + u.RawQuery, true
	}
	return origin + path, true
}

func callbackSegment(value string) bool {
	return value != "" && strings.IndexFunc(value, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-')
	}) == -1
}

func isAuthCookie(name string) bool {
	if bare, ok := strings.CutPrefix(name, "__Secure-"); ok {
		name = bare
	} else {
		name = strings.TrimPrefix(name, "__Host-")
	}
	// Neon currently sends both spellings of the challenge cookie.
	for _, prefix := range []string{"neon-auth.", "better-auth."} {
		for _, field := range []string{"session_token", "session_data", "session_challenge", "session_challange", "dont_remember", "state", "oauth_state"} {
			base := prefix + field
			if name == base {
				return true
			}
			chunk, ok := strings.CutPrefix(name, base+".")
			if ok && chunk != "" && strings.Trim(chunk, "0123456789") == "" {
				return true
			}
		}
	}
	return false
}

func copyCookies(headers http.Header, from *http.Request) {
	target := http.Request{Header: headers}
	for _, cookie := range from.Cookies() {
		if isAuthCookie(cookie.Name) {
			target.AddCookie(cookie)
		}
	}
}

func (p *Proxy) modifyResponse(res *http.Response) error {
	for key := range res.Header {
		switch http.CanonicalHeaderKey(key) {
		case "Content-Type", "Content-Encoding", "Content-Length", "Location", "Retry-After", "Set-Cookie":
		default:
			res.Header.Del(key)
		}
	}
	if location := res.Header.Get("Location"); location != "" {
		if res.Request.URL.Path != p.base.JoinPath("sign-in/social").Path || !p.authorizationURL(location) {
			return errors.New("unexpected auth redirect")
		}
	}
	cookies := res.Cookies()
	res.Header.Del("Set-Cookie")
	for _, cookie := range cookies {
		if !isAuthCookie(cookie.Name) {
			continue
		}
		if strings.HasPrefix(cookie.Name, "__Host-") && !cookie.Secure {
			continue
		}
		// Profile sync also receives the first-party session cookie on /api/v1.
		cookie.Domain = ""
		cookie.Path = "/"
		cookie.Partitioned = false
		res.Header.Add("Set-Cookie", cookie.String())
	}

	if res.Request.URL.Path == p.base.JoinPath("sign-in/social").Path && res.StatusCode == http.StatusOK {
		var result struct {
			URL      string `json:"url"`
			Redirect *bool  `json:"redirect"`
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, 16<<10))
		_ = res.Body.Close()
		if err != nil || json.Unmarshal(data, &result) != nil || !p.authorizationURL(result.URL) || result.Redirect == nil {
			return errors.New("invalid Google authorization response")
		}
		data, err = json.Marshal(result)
		if err != nil {
			return err
		}
		res.Body = io.NopCloser(bytes.NewReader(data))
		res.ContentLength = int64(len(data))
		res.Header.Del("Content-Length")
	}
	return nil
}

func (p *Proxy) authorizationURL(value string) bool {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "https" || u.User != nil || u.RawPath != "" {
		return false
	}
	if u.Host == "accounts.google.com" && (u.Path == "/o/oauth2/auth" || u.Path == "/o/oauth2/v2/auth") {
		return true
	}
	// Managed Neon Auth can begin Google OAuth through its own top-level initializer.
	return u.Host == p.base.Host && u.Path == p.base.JoinPath("sign-in/social/init").Path
}
