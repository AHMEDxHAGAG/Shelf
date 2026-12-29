package covers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
)

type coverTransport func(*http.Request) (*http.Response, error)

func (fn coverTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestCoverRedirectAllowlist(t *testing.T) {
	original := httptest.NewRequest("GET", "https://covers.openlibrary.org/b/id/9-L.jpg?default=false", nil)
	for _, target := range []string{
		"https://archive.org/download/l_covers_0000/l_covers_0000_00.zip/0000000009-L.jpg",
		"https://ia800000.us.archive.org/view_archive.php?archive=/1/items/l_covers_0000/l_covers_0000_00.zip&file=0000000009-L.jpg",
		"https://archive.org/download/olcovers24/olcovers24-L.zip/245260-L.jpg",
		"https://ia600603.us.archive.org/view_archive.php?archive=/35/items/olcovers24/olcovers24-L.zip&file=245260-L.jpg",
		"https://archive.org/download/olcovers8/olcovers8-M.zip/86758-M.jpg",
		"https://ia800508.us.archive.org/view_archive.php?archive=/16/items/olcovers8/olcovers8-S.zip&file=86758-S.jpg",
	} {
		req := httptest.NewRequest("GET", target, nil)
		req.Header.Set("Cookie", "unneeded")
		req.Header.Set("Authorization", "unneeded")
		req.Header.Set("Referer", original.URL.String())
		if err := checkCoverRedirect(req, []*http.Request{original, original, original}); err != nil {
			t.Errorf("allowed redirect to %s failed: %v", target, err)
		}
		if req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" || req.Header.Get("Referer") != "" {
			t.Error("redirect retained a credential or referrer")
		}
	}
	for _, target := range []string{
		"https://localhost/b/id/9-L.jpg", "https://127.0.0.1/b/id/9-L.jpg", "https://169.254.169.254/b/id/9-L.jpg",
		"https://10.0.0.1/b/id/9-L.jpg", "https://[::1]/b/id/9-L.jpg", "https://[::ffff:127.0.0.1]/b/id/9-L.jpg",
		"https://fakearchive.org/download/l_covers_0000/0000000009-L.jpg",
		"https://archive.org.untrusted.test/download/l_covers_0000/0000000009-L.jpg",
		"https://archive.org/download/another_item/0000000009-L.jpg", "https://archive.org:444/download/l_covers_0000/0000000009-L.jpg",
		"https://archive.org/download/olcovers/245260-L.jpg",
		"https://archive.org/download/olcovers24_extra/245260-L.jpg",
		"http://covers.openlibrary.org/b/id/9-L.jpg", "https://user:secret@covers.openlibrary.org/b/id/9-L.jpg",
		"https://archive.org/view_archive.php?archive=/other/file.zip&file=0000000009-L.jpg",
		"https://archive.org/view_archive.php?archive=/35/items/olcovers24/olcovers24-X.zip&file=245260-L.jpg",
	} {
		req := httptest.NewRequest("GET", target, nil)
		if err := checkCoverRedirect(req, []*http.Request{original}); err == nil {
			t.Errorf("redirect incorrectly allowed: %s", target)
		}
	}
	if err := checkCoverRedirect(original, []*http.Request{original, original, original, original}); err == nil {
		t.Error("allowed a fourth redirect")
	}
	google := httptest.NewRequest("GET", "https://books.google.com/books/content?id=volume", nil)
	if err := checkCoverRedirect(httptest.NewRequest("GET", "https://books.googleusercontent.com/books/content?id=volume", nil), []*http.Request{google}); err != nil {
		t.Error(err)
	}
	if err := checkCoverRedirect(httptest.NewRequest("GET", "https://books.googleusercontent.com/search", nil), []*http.Request{google}); err == nil {
		t.Error("Google redirect accepted a non-cover path")
	}
}

func TestPinnedDialRejectsNonpublicAddresses(t *testing.T) {
	for _, addr := range []string{
		"127.0.0.1", "169.254.169.254", "10.0.0.1", "100.64.0.1", "172.16.0.1", "192.168.0.1",
		"0.0.0.0", "198.18.0.1", "192.0.2.1", "240.1.2.3", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8",
		"64:ff9b::a00:1", "fe80::1", "fc00::1", "2001:db8::1", "2002:7f00:1::1",
	} {
		t.Run(addr, func(t *testing.T) {
			resolve := func(context.Context, string, string) ([]netip.Addr, error) {
				// Reject the whole DNS answer set, even with a valid first address.
				return []netip.Addr{netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr(addr)}, nil
			}
			dial := func(context.Context, string, string) (net.Conn, error) {
				t.Error("dialed despite non-public result")
				return nil, errors.New("unexpected dial")
			}
			if _, err := PinnedDial(resolve, dial)(t.Context(), "tcp", "covers.openlibrary.org:443"); err == nil {
				t.Error("non-public DNS answer was accepted")
			}
		})
	}
}

func TestPinnedDialUsesValidatedAddress(t *testing.T) {
	resolve := func(_ context.Context, network, host string) ([]netip.Addr, error) {
		if network != "ip" || host != "covers.openlibrary.org." {
			t.Errorf("resolver received %q %q", network, host)
		}
		return []netip.Addr{netip.MustParseAddr("2606:4700::1111")}, nil
	}
	attempted := false
	dial := func(_ context.Context, network, address string) (net.Conn, error) {
		attempted = true
		if network != "tcp" || address != "[2606:4700::1111]:443" {
			t.Errorf("dial received %q %q", network, address)
		}
		first, second := net.Pipe()
		second.Close()
		return first, nil
	}
	conn, err := PinnedDial(resolve, dial)(t.Context(), "tcp", "covers.openlibrary.org:443")
	if err != nil || !attempted {
		t.Fatalf("pinned dial attempted=%v, err=%v", attempted, err)
	}
	conn.Close()
}

func TestProviderDownloadDecompressedSizeLimit(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("provider request has ambient credentials")
		}
		if r.Header.Get("Accept-Encoding") != "gzip" {
			t.Error("fixture needs standard transport decompression")
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Content-Encoding", "gzip")
		writer := gzip.NewWriter(w)
		_, _ = writer.Write(bytes.Repeat([]byte("x"), maxDownloadBytes+1))
		_ = writer.Close()
	}))
	defer remote.Close()
	target, err := url.Parse(remote.URL)
	if err != nil {
		t.Fatal(err)
	}
	download := newCoverDownloader()
	download.Transport = coverTransport(func(req *http.Request) (*http.Response, error) {
		copy := req.Clone(req.Context())
		copy.URL.Scheme, copy.URL.Host = target.Scheme, target.Host
		return http.DefaultTransport.RoundTrip(copy)
	})
	handler := &Handler{download: download, userAgent: "Shelf/1.0 (covers@example.test)"}
	_, err = handler.downloadImage(t.Context(), "https://covers.openlibrary.org/b/id/9-L.jpg?default=false", true)
	requireImageStatus(t, err, http.StatusRequestEntityTooLarge)
}

func TestVercelBlobPutAndDelete(t *testing.T) {
	const publicHost = "shelf-test.public.blob.vercel-storage.com"
	const requested = "covers/example/unique.jpg"
	const actual = requested
	const publicURL = "https://" + publicHost + "/" + actual
	mux := http.NewServeMux()
	mux.HandleFunc("PUT /", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Query().Get("pathname") != requested || req.Header.Get("x-content-type") != "image/jpeg" ||
			req.Header.Get("x-add-random-suffix") != "0" || req.Header.Get("x-vercel-blob-access") != "public" {
			t.Errorf("PUT request = %s %v", req.URL, req.Header)
		}
		data, err := io.ReadAll(req.Body)
		if err != nil || string(data) != "a jpeg" {
			t.Errorf("PUT body = %q, err=%v", data, err)
		}
		fmt.Fprintf(w, `{"url":%q,"pathname":%q}`, publicURL, actual)
	})
	mux.HandleFunc("POST /delete", func(w http.ResponseWriter, req *http.Request) {
		var data struct {
			URLs []string `json:"urls"`
		}
		if err := json.NewDecoder(req.Body).Decode(&data); err != nil || len(data.URLs) != 1 || data.URLs[0] != publicURL {
			t.Errorf("DELETE request = %+v, err=%v", data, err)
		}
		w.WriteHeader(http.StatusOK)
	})
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer test-blob-token" || req.Header.Get("x-api-version") != "13" {
			t.Errorf("missing Blob authorization or protocol version: %v", req.Header)
		}
		mux.ServeHTTP(w, req)
	}))
	defer mock.Close()
	client := NewBlobClient("test-blob-token", publicHost)
	client.endpoint = mock.URL
	result, err := client.put(t.Context(), requested, []byte("a jpeg"))
	if err != nil || result.Pathname != actual || result.URL != publicURL {
		t.Fatalf("Blob PUT = %+v, err=%v", result, err)
	}
	if err := client.Delete(t.Context(), publicURL); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{
		strings.Replace(publicURL, "https:", "http:", 1),
		"https://other.public.blob.vercel-storage.com/" + actual,
		"https://" + publicHost + ".untrusted.test/" + actual,
	} {
		if err := client.Delete(t.Context(), target); err == nil {
			t.Errorf("Blob DELETE accepted invalid response URL %s", target)
		}
	}
}

type failingReadCloser struct {
	err error
}

func (f failingReadCloser) Read([]byte) (int, error) { return 0, f.err }
func (f failingReadCloser) Close() error             { return nil }

func TestDownloadImageErrorClassificationAndSniffing(t *testing.T) {
	var validJPEG bytes.Buffer
	if err := jpeg.Encode(&validJPEG, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	jpegData := validJPEG.Bytes()
	pngData := pngBytes(t, image.NewRGBA(image.Rect(0, 0, 8, 8)))

	makeHandler := func(fn coverTransport) *Handler {
		dl := newCoverDownloader()
		dl.Transport = fn
		return &Handler{download: dl, userAgent: buildUserAgent("")}
	}
	if ua := buildUserAgent(""); ua != "Shelf/1.0" {
		t.Fatalf("empty contact User-Agent = %q, want Shelf/1.0", ua)
	}
	if ua := buildUserAgent("me@example.test"); ua != "Shelf/1.0 (me@example.test)" {
		t.Fatalf("contact User-Agent = %q", ua)
	}
	if !strings.Contains(strings.ToLower(unsupportedUploadImage.Message), "png") {
		t.Fatalf("upload unsupported message omits png: %q", unsupportedUploadImage.Message)
	}

	const coverURL = "https://covers.openlibrary.org/b/id/42-M.jpg?default=false"

	// image/jpg and application/octet-stream with valid magic bytes succeed.
	for _, tc := range []struct {
		name string
		ct   string
		body []byte
	}{
		{"image-jpg", "image/jpg", jpegData},
		{"octet-stream-jpeg", "application/octet-stream", jpegData},
		{"octet-stream-png", "application/octet-stream", pngData},
		{"empty-ct-png", "", pngData},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := makeHandler(func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": {tc.ct}},
					Body:       io.NopCloser(bytes.NewReader(tc.body)),
				}, nil
			})
			out, err := h.downloadImage(t.Context(), coverURL, true)
			if err != nil || http.DetectContentType(out) != "image/jpeg" {
				t.Fatalf("%s failed: err=%v, ct=%s", tc.name, err, http.DetectContentType(out))
			}
		})
	}

	// HTML error pages, mismatched MIME, corrupt bodies, and I/O errors return 502 provider_failure.
	for _, tc := range []struct {
		name string
		resp *http.Response
		err  error
		want int
	}{
		{"html-error-page", &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"text/html; charset=utf-8"}},
			Body:       io.NopCloser(strings.NewReader("<html>503</html>")),
		}, nil, http.StatusBadGateway},
		{"octet-stream-html", &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"application/octet-stream"}},
			Body:       io.NopCloser(strings.NewReader("<html>not an image</html>")),
		}, nil, http.StatusBadGateway},
		{"corrupt-jpeg", &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"image/jpeg"}},
			Body:       io.NopCloser(bytes.NewReader([]byte{0xff, 0xd8, 0xff, 0x00})),
		}, nil, http.StatusBadGateway},
		{"body-io-error", &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"image/jpeg"}},
			Body:       failingReadCloser{err: io.ErrUnexpectedEOF},
		}, nil, http.StatusBadGateway},
		{"body-timeout", &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"image/jpeg"}},
			Body:       failingReadCloser{err: context.DeadlineExceeded},
		}, nil, http.StatusServiceUnavailable},
		{"upstream-503", &http.Response{
			StatusCode: http.StatusServiceUnavailable,
			Header:     http.Header{},
			Body:       io.NopCloser(strings.NewReader("busy")),
		}, nil, http.StatusServiceUnavailable},
		{"transport-timeout", nil, &net.DNSError{IsTimeout: true}, http.StatusServiceUnavailable},
		{"transport-error", nil, errors.New("connection reset"), http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := makeHandler(func(*http.Request) (*http.Response, error) {
				return tc.resp, tc.err
			})
			_, err := h.downloadImage(t.Context(), coverURL, true)
			requireImageStatus(t, err, tc.want)
		})
	}

	// Upstream 429 propagates Retry-After (clamped).
	h429 := makeHandler(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusTooManyRequests,
			Header:     http.Header{"Retry-After": {"42"}},
			Body:       io.NopCloser(strings.NewReader("slow down")),
		}, nil
	})
	_, err := h429.downloadImage(t.Context(), coverURL, true)
	var rl *upstreamRateLimitError
	if !errors.As(err, &rl) || rl.retryAfter != "42" {
		t.Fatalf("429 error = %v, want retryAfter=42", err)
	}
	if got := parseCoverRetryAfter("999999"); got != "300" {
		t.Fatalf("clamped Retry-After = %q, want 300", got)
	}
	if got := parseCoverRetryAfter(time.Now().Add(10 * time.Minute).UTC().Format(http.TimeFormat)); got != "300" {
		t.Fatalf("clamped HTTP-date Retry-After = %q, want 300", got)
	}

	// MaxBytesReader overshoot maps cleanly to 413 too_large (chunked upload protection).
	w := httptest.NewRecorder()
	oversized := bytes.NewReader(bytes.Repeat([]byte{0xff}, maxUploadBytes+10))
	_, err = processImage(http.MaxBytesReader(w, io.NopCloser(oversized), maxUploadBytes), "image/jpeg", maxUploadBytes)
	requireImageStatus(t, err, http.StatusRequestEntityTooLarge)
}

func TestDownloadImageRetriesConnectionResetAndRespectsSafetyGuards(t *testing.T) {
	prevDelay := coverRetryDelay
	coverRetryDelay = 0
	t.Cleanup(func() { coverRetryDelay = prevDelay })

	var validJPEG bytes.Buffer
	if err := jpeg.Encode(&validJPEG, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	jpegData := validJPEG.Bytes()
	const coverURL = "https://covers.openlibrary.org/b/id/42-L.jpg?default=false"

	makeHandler := func(fn coverTransport) *Handler {
		dl := newCoverDownloader()
		dl.Transport = fn
		return &Handler{download: dl, userAgent: buildUserAgent("")}
	}

	t.Run("transport-reset-recovers-with-fresh-connection", func(t *testing.T) {
		attempts := 0
		h := makeHandler(func(r *http.Request) (*http.Response, error) {
			attempts++
			if attempts == 1 {
				if r.Close {
					t.Errorf("first attempt unexpectedly disabled keep-alive")
				}
				return nil, &net.OpError{Op: "read", Net: "tcp", Err: syscall.ECONNRESET}
			}
			if !r.Close {
				t.Errorf("retry attempt did not force fresh connection (req.Close=false)")
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"image/jpeg"}},
				Body:       io.NopCloser(bytes.NewReader(jpegData)),
			}, nil
		})
		out, err := h.downloadImage(t.Context(), coverURL, true)
		if err != nil || http.DetectContentType(out) != "image/jpeg" || attempts != 2 {
			t.Fatalf("got attempts=%d err=%v ct=%s", attempts, err, http.DetectContentType(out))
		}
	})

	t.Run("body-unexpected-eof-retries-once", func(t *testing.T) {
		attempts := 0
		h := makeHandler(func(*http.Request) (*http.Response, error) {
			attempts++
			if attempts == 1 {
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": {"image/jpeg"}},
					Body:       failingReadCloser{err: io.ErrUnexpectedEOF},
				}, nil
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"image/jpeg"}},
				Body:       io.NopCloser(bytes.NewReader(jpegData)),
			}, nil
		})
		out, err := h.downloadImage(t.Context(), coverURL, true)
		if err != nil || http.DetectContentType(out) != "image/jpeg" || attempts != 2 {
			t.Fatalf("got attempts=%d err=%v ct=%s", attempts, err, http.DetectContentType(out))
		}
	})

	t.Run("redirect-allowlist-error-never-retries", func(t *testing.T) {
		attempts := 0
		h := makeHandler(func(*http.Request) (*http.Response, error) {
			attempts++
			return nil, errors.New("invalid provider cover redirect")
		})
		_, err := h.downloadImage(t.Context(), coverURL, true)
		requireImageStatus(t, err, http.StatusBadGateway)
		if attempts != 1 {
			t.Fatalf("redirect error retried %d times, want 1", attempts)
		}
	})

	t.Run("tight-deadline-skips-retry", func(t *testing.T) {
		attempts := 0
		h := makeHandler(func(*http.Request) (*http.Response, error) {
			attempts++
			return nil, io.EOF
		})
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		_, err := h.downloadImage(ctx, coverURL, true)
		requireImageStatus(t, err, http.StatusBadGateway)
		if attempts != 1 {
			t.Fatalf("tight deadline retried %d times, want 1", attempts)
		}
	})

	t.Run("fallback-policy", func(t *testing.T) {
		full := t.Context()
		tight, cancelTight := context.WithTimeout(full, time.Second)
		defer cancelTight()
		canceled, cancel := context.WithCancel(full)
		cancel()

		if !shouldFallbackOpenLibraryCover(tight, httpx.Unavailable) {
			t.Fatal("404 Unavailable must fall back even with tight deadline")
		}
		if shouldFallbackOpenLibraryCover(canceled, httpx.Unavailable) {
			t.Fatal("canceled context must not fall back")
		}
		for _, err := range []error{imageTooLarge(maxDownloadBytes), coverDownloadFailure} {
			if !shouldFallbackOpenLibraryCover(full, err) {
				t.Fatalf("expected fallback with budget for %v", err)
			}
			if shouldFallbackOpenLibraryCover(tight, err) {
				t.Fatalf("unexpected fallback without budget for %v", err)
			}
		}
		for _, err := range []error{&upstreamRateLimitError{retryAfter: "10"}, httpx.Temporary} {
			if shouldFallbackOpenLibraryCover(full, err) {
				t.Fatalf("must not fall back for %v", err)
			}
		}
	})
}
