package app

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/covers"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

func TestPublicLibraryAllowlistMatchesManifest(t *testing.T) {
	manifestRaw, err := os.ReadFile("../../public/midnight-shelf.json")
	if err != nil {
		t.Fatal(err)
	}
	var manifest []struct {
		ID        string `json:"id"`
		StreamURL string `json:"streamUrl"`
		CoverURL  string `json:"coverUrl"`
		Format    string `json:"format"`
		Size      int64  `json:"size"`
	}
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		t.Fatal(err)
	}
	var allowlist []publicAllowlistEntry
	if err := json.Unmarshal(publicLibraryAllowlistJSON, &allowlist); err != nil {
		t.Fatal(err)
	}
	if len(allowlist) != len(manifest) {
		t.Fatalf("allowlist has %d entries, manifest has %d", len(allowlist), len(manifest))
	}
	for i := range manifest {
		wantID := computePublicBookID(manifest[i].StreamURL)
		if allowlist[i].BookID != wantID || allowlist[i].StreamURL != manifest[i].StreamURL || allowlist[i].CoverURL != manifest[i].CoverURL || allowlist[i].Format != manifest[i].Format {
			t.Fatalf("entry %d mismatch: got %+v, want bookId=%s stream=%s cover=%s format=%s",
				i, allowlist[i], wantID, manifest[i].StreamURL, manifest[i].CoverURL, manifest[i].Format)
		}
	}
	parsed, err := parsePublicAllowlist(publicLibraryAllowlistJSON)
	if err != nil {
		t.Fatalf("parsePublicAllowlist failed: %v", err)
	}
	if len(parsed) < len(manifest) {
		t.Fatalf("parsed map too small: %d < %d", len(parsed), len(manifest))
	}
}

func TestPublicLibraryProxyStreamAndCover(t *testing.T) {
	pdfBytes := []byte("%PDF-1.7\n0123456789abcdef\n%%EOF")
	cover := image.NewGray(image.Rect(0, 0, 600, 800))
	for i := range cover.Pix {
		cover.Pix[i] = byte(i*37 + i/600)
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, cover, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	jpegBytes := encoded.Bytes()

	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Errorf("client credentials leaked upstream: cookie=%q auth=%q", r.Header.Get("Cookie"), r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/book.pdf":
			if rng := r.Header.Get("Range"); rng == "bytes=0-7" {
				w.Header().Set("Content-Type", "application/pdf")
				w.Header().Set("Accept-Ranges", "bytes")
				w.Header().Set("Content-Range", "bytes 0-7/31")
				w.Header().Set("Content-Length", "8")
				w.WriteHeader(http.StatusPartialContent)
				if r.Method != http.MethodHead {
					_, _ = w.Write(pdfBytes[:8])
				}
				return
			}
			w.Header().Set("Content-Type", "application/pdf")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Length", "31")
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write(pdfBytes)
			}
		case "/html-error.pdf":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<html>blocked</html>"))
		case "/cover.jpg":
			if r.URL.RawQuery != "" {
				t.Error("unexpected query forwarded")
			}
			w.Header().Set("Content-Type", "image/jpeg")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(jpegBytes)
		case "/cover.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
		case "/redirect-ssrf":
			http.Redirect(w, r, "https://127.0.0.1/secret", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	client := upstream.Client()
	client.CheckRedirect = checkPublicLibraryRedirect
	transport := client.Transport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	transport.DisableCompression = true
	client.Transport = transport

	proxy := &publicLibraryProxy{
		client:      client,
		validateURL: func(u *url.URL) bool { return u != nil && u.Scheme == "https" },
		byID: map[string]publicAllowlistEntry{
			"test-pdf": {
				ID:        "test-pdf",
				BookID:    "test-pdf",
				StreamURL: upstream.URL + "/book.pdf",
				CoverURL:  upstream.URL + "/cover.jpg",
				Format:    "pdf",
				Size:      int64(len(pdfBytes)),
			},
			"test-html-pdf": {
				ID:        "test-html-pdf",
				BookID:    "test-html-pdf",
				StreamURL: upstream.URL + "/html-error.pdf",
				CoverURL:  upstream.URL + "/cover.svg",
				Format:    "pdf",
			},
			"test-ssrf": {
				ID:        "test-ssrf",
				BookID:    "test-ssrf",
				StreamURL: upstream.URL + "/redirect-ssrf",
				CoverURL:  upstream.URL + "/redirect-ssrf",
				Format:    "pdf",
			},
		},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/public/library/stream/{bookId}", proxy.streamHandler())
	mux.HandleFunc("GET /api/v1/public/library/cover/{bookId}", proxy.coverHandler())

	// 1. Full 200 PDF stream.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/public/library/stream/test-pdf", nil)
	req.Header.Set("Cookie", "secret=1")
	req.Header.Set("Authorization", "Bearer nope")
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != string(pdfBytes) {
		t.Fatalf("200 stream failed: code=%d len=%d", rec.Code, rec.Body.Len())
	}
	if rec.Header().Get("Content-Type") != "application/pdf" ||
		rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		rec.Header().Get("Accept-Ranges") != "bytes" ||
		!strings.Contains(rec.Header().Get("Cache-Control"), "public") {
		t.Fatalf("unexpected headers: %+v", rec.Header())
	}

	// 2. Partial 206 Range stream.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/public/library/stream/test-pdf", nil)
	req.Header.Set("Range", "bytes=0-7")
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.String() != string(pdfBytes[:8]) ||
		rec.Header().Get("Content-Range") != "bytes 0-7/31" || rec.Header().Get("Content-Length") != "8" {
		t.Fatalf("206 stream failed: code=%d range=%q body=%q", rec.Code, rec.Header().Get("Content-Range"), rec.Body.String())
	}

	// 3. HEAD returns empty body with headers.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodHead, "/api/v1/public/library/stream/test-pdf", nil))
	if rec.Code != http.StatusOK || rec.Body.Len() != 0 || rec.Header().Get("Content-Length") != "31" {
		t.Fatalf("HEAD stream failed: code=%d len=%d cl=%q", rec.Code, rec.Body.Len(), rec.Header().Get("Content-Length"))
	}

	// 4. Valid raster cover image.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/public/library/cover/test-pdf", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" || rec.Body.Len() != len(jpegBytes) {
		t.Fatalf("cover fetch failed: code=%d ct=%q len=%d", rec.Code, rec.Header().Get("Content-Type"), rec.Body.Len())
	}

	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/public/library/cover/test-pdf?size=shelf", nil))
	thumbnail, err := jpeg.DecodeConfig(bytes.NewReader(rec.Body.Bytes()))
	if err != nil || thumbnail.Width != 240 || thumbnail.Height != 320 || rec.Body.Len() >= len(jpegBytes) {
		t.Fatalf("unexpected shelf preview: %+v %v", thumbnail, err)
	}

	// 5. Rejects unknown bookId, query-string URL injection, and invalid Range.
	for _, tc := range []struct {
		target string
		rng    string
		want   int
	}{
		{"/api/v1/public/library/stream/does-not-exist", "", http.StatusNotFound},
		{"/api/v1/public/library/cover/test-pdf?size=shelf&url=anything", "", http.StatusBadRequest},
		{"/api/v1/public/library/stream/test-pdf?size=shelf", "", http.StatusBadRequest},
		{"/api/v1/public/library/cover/does-not-exist", "", http.StatusNotFound},
		{"/api/v1/public/library/stream/test-pdf?url=https://169.254.169.254/latest", "", http.StatusBadRequest},
		{"/api/v1/public/library/cover/test-pdf?url=https://evil.example/x.jpg", "", http.StatusBadRequest},
		{"/api/v1/public/library/stream/test-pdf", "items=0-5", http.StatusBadRequest},
		{"/api/v1/public/library/stream/test-html-pdf", "", http.StatusBadGateway},
		{"/api/v1/public/library/cover/test-html-pdf", "", http.StatusBadGateway},
	} {
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, tc.target, nil)
		if tc.rng != "" {
			req.Header.Set("Range", tc.rng)
		}
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s (range=%q) = %d, want %d", tc.target, tc.rng, rec.Code, tc.want)
		}
	}

	// 6. Redirect SSRF guard blocks non-HTTPS, private IPs, and localhost.
	for _, badURL := range []string{
		"http://example.com/a.pdf",
		"https://localhost/a.pdf",
		"https://user:pass@example.com/a.pdf",
		"https://example.com:8443/a.pdf",
	} {
		u, _ := url.Parse(badURL)
		if validateUpstreamPublicURL(u) {
			t.Fatalf("expected %s to be rejected", badURL)
		}
		r := httptest.NewRequest(http.MethodGet, badURL, nil)
		if err := checkPublicLibraryRedirect(r, []*http.Request{httptest.NewRequest(http.MethodGet, "https://example.com/", nil)}); !errors.Is(err, errProxyRedirect) {
			t.Fatalf("redirect to %s was not blocked: %v", badURL, err)
		}
	}

	// Verify covers.PinnedDial rejects private/loopback/link-local IPs.
	for _, addr := range []string{"127.0.0.1", "169.254.169.254", "10.0.0.5", "192.168.1.1", "::1"} {
		dial := covers.PinnedDial(
			func(context.Context, string, string) ([]netip.Addr, error) {
				return []netip.Addr{netip.MustParseAddr(addr)}, nil
			},
			func(context.Context, string, string) (net.Conn, error) {
				t.Fatalf("dial must never run for %s", addr)
				return nil, nil
			},
		)
		if _, err := dial(context.Background(), "tcp", "example.com:443"); err == nil {
			t.Fatalf("expected PinnedDial to block %s", addr)
		}
	}
}

func TestPublicProxyWorksWithoutDatabaseAndIsolatesPrivateRoutes(t *testing.T) {
	verifier := verifyFunc(func(context.Context, string) (string, error) {
		return "", httpx.Unauthenticated
	})
	handler := newHandlerWith(nil, nil, verifier, Handlers{})

	// Unknown public bookId returns 404 (not 503), proving DB is not required.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/public/library/stream/unknown-id", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("stream unknown-id with nil db = %d, want 404", rec.Code)
	}

	// Private space routes remain strictly blocked (503/401) when unauthenticated.
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/spaces/11111111-1111-4111-8111-111111111111/shelf", nil))
	if rec.Code == http.StatusOK {
		t.Fatalf("private space unexpectedly returned 200")
	}

	// Arbitrary URL path segments with // or .. are rejected.
	for _, path := range []string{
		"/api/v1/public/library/stream/https://evil.example/x.pdf",
		"/api/v1/public/library/cover/../secret",
	} {
		rec = httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("GET %s = %d, want 404", path, rec.Code)
		}
	}
}
