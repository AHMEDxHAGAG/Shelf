package covers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

type coverTransport func(*http.Request) (*http.Response, error)

func (fn coverTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestCoverRedirectAllowlist(t *testing.T) {
	original := httptest.NewRequest("GET", "https://covers.openlibrary.org/b/id/9-L.jpg?default=false", nil)
	for _, target := range []string{
		"https://archive.org/download/l_covers_0000/l_covers_0000_00.zip/0000000009-L.jpg",
		"https://ia800000.us.archive.org/view_archive.php?archive=/1/items/l_covers_0000/l_covers_0000_00.zip&file=0000000009-L.jpg",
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
		"http://covers.openlibrary.org/b/id/9-L.jpg", "https://user:secret@covers.openlibrary.org/b/id/9-L.jpg",
		"https://archive.org/view_archive.php?archive=/other/file.zip&file=0000000009-L.jpg",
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
			if _, err := pinnedDial(resolve, dial)(t.Context(), "tcp", "covers.openlibrary.org:443"); err == nil {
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
	conn, err := pinnedDial(resolve, dial)(t.Context(), "tcp", "covers.openlibrary.org:443")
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
	const actual = "covers/example/unique-random.jpg"
	const publicURL = "https://" + publicHost + "/" + actual
	mux := http.NewServeMux()
	mux.HandleFunc("PUT /", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Query().Get("pathname") != requested || req.Header.Get("x-content-type") != "image/jpeg" ||
			req.Header.Get("x-add-random-suffix") != "1" || req.Header.Get("x-vercel-blob-access") != "public" {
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
