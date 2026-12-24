package pdfs

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func uploadInput() UploadInput {
	digest := sha256.Sum256([]byte("%PDF-test"))
	return UploadInput{"book.pdf", 9, hex.EncodeToString(digest[:]), true}
}

func testStorage(t *testing.T) *Storage {
	t.Helper()
	s, err := NewStorage(StorageConfig{Bucket: "private-pdfs", Region: "us-east-1", Endpoint: "https://objects.example", AccessKeyID: "test-key", SecretAccessKey: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestUploadValidation(t *testing.T) {
	if err := uploadInput().Validate(); err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*UploadInput){
		func(u *UploadInput) { u.LegalAttestation = false },
		func(u *UploadInput) { u.ByteSize = MaxPDFBytes + 1 },
		func(u *UploadInput) { u.ByteSize = 0 },
		func(u *UploadInput) { u.SHA256 = "abcd" },
		func(u *UploadInput) { u.SHA256 = strings.ToUpper(u.SHA256) },
		func(u *UploadInput) { u.OriginalFilename = "../book.pdf" },
		func(u *UploadInput) { u.OriginalFilename = `C:\book.pdf` },
		func(u *UploadInput) { u.OriginalFilename = "book\n.pdf" },
		func(u *UploadInput) { u.OriginalFilename = "book.html" },
	} {
		u := uploadInput()
		mutate(&u)
		if err := u.Validate(); err == nil {
			t.Errorf("accepted invalid upload: %+v", u)
		}
	}
}

func TestStorageConfiguration(t *testing.T) {
	for _, endpoint := range []string{"http://objects.example", "https://user:pass@objects.example", "https://objects.example/path", "https://objects.example?x=1", "https://objects.example#fragment"} {
		_, err := NewStorage(StorageConfig{"private-pdfs", "us-east-1", endpoint, "key", "secret"})
		if err == nil {
			t.Errorf("accepted endpoint %s", endpoint)
		}
	}
	if _, err := NewStorage(StorageConfig{}); err == nil {
		t.Fatal("accepted unconfigured storage")
	}
}

func TestSignedRequests(t *testing.T) {
	s := testStorage(t)
	key := ObjectKey(uuid.New(), uuid.New())
	u := uploadInput()
	put, err := s.PresignUpload(t.Context(), key, u)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(put.URL)
	if err != nil {
		t.Fatal(err)
	}
	q := parsed.Query()
	if parsed.Host != "objects.example" || parsed.Path != "/private-pdfs/"+key || q.Get("X-Amz-Expires") != "300" {
		t.Fatal("incorrect upload destination or expiry")
	}
	signed := q.Get("X-Amz-SignedHeaders")
	for _, name := range []string{"if-none-match", "content-length"} {
		if !strings.Contains(signed, name) {
			t.Errorf("%s not signed: %s", name, signed)
		}
	}
	if put.RequiredHeaders.Get("If-None-Match") != "*" {
		t.Fatal("upload can overwrite existing object")
	}
	if q.Get("x-amz-checksum-sha256") != u.checksum() && put.RequiredHeaders.Get("X-Amz-Checksum-Sha256") != u.checksum() {
		t.Fatal("missing integrity checksum")
	}
	if time.Until(put.ExpiresAt) > UploadLifetime {
		t.Fatal("excessive upload lifetime")
	}
	get, err := s.PresignRead(t.Context(), key, `"verified-etag"`)
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ = url.Parse(get.URL)
	q = parsed.Query()
	if q.Get("X-Amz-Expires") != "60" || q.Get("response-cache-control") != "private, no-store" {
		t.Fatal("read expiry or cache policy incorrect")
	}
	if get.RequiredHeaders.Get("If-Match") != `"verified-etag"` || !strings.Contains(q.Get("X-Amz-SignedHeaders"), "if-match") {
		t.Fatal("read not pinned to verified object")
	}
	if strings.Contains(q.Get("X-Amz-SignedHeaders"), "range") {
		t.Fatal("reader must be able to request different ranges")
	}
	for _, bad := range []string{"../cover.jpg", "pdfs/public/file.pdf", ObjectKey(uuid.Nil, uuid.New())} {
		if _, err := s.PresignUpload(t.Context(), bad, u); err == nil {
			t.Errorf("accepted %s", bad)
		}
		if _, err := s.PresignRead(t.Context(), bad, "etag"); err == nil {
			t.Errorf("read accepted %s", bad)
		}
		if err := s.Delete(t.Context(), bad); err == nil {
			t.Errorf("delete accepted %s", bad)
		}
	}
}

func TestVerifyUploaded(t *testing.T) {
	u := uploadInput()
	for _, scenario := range []string{"valid", "size", "checksum", "content-type", "etag", "magic", "extra-bytes", "missing", "changed"} {
		t.Run(scenario, func(t *testing.T) {
			reads := 0
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "HEAD" {
					if scenario == "missing" {
						w.WriteHeader(404)
						return
					}
					length, checksum, contentType, etag := "9", u.checksum(), "application/pdf", `"version-1"`
					switch scenario {
					case "size":
						length = "10"
					case "checksum":
						checksum = base64.StdEncoding.EncodeToString(make([]byte, 32))
					case "content-type":
						contentType = "text/html"
					case "etag":
						etag = ""
					}
					w.Header().Set("Content-Length", length)
					w.Header().Set("Content-Type", contentType)
					w.Header().Set("ETag", etag)
					w.Header().Set("x-amz-checksum-sha256", checksum)
					return
				}
				reads++
				if r.Header.Get("Range") != "bytes=0-4" || r.Header.Get("If-Match") != `"version-1"` {
					t.Error("prefix read not bounded or version pinned")
				}
				if scenario == "changed" {
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
				w.WriteHeader(http.StatusPartialContent)
				switch scenario {
				case "magic":
					fmt.Fprint(w, "<html")
				case "extra-bytes":
					fmt.Fprint(w, "%PDF-extra")
				default:
					fmt.Fprint(w, "%PDF-")
				}
			}))
			defer server.Close()
			s, err := NewStorage(StorageConfig{"private-pdfs", "us-east-1", server.URL, "key", "secret"})
			if err != nil {
				t.Fatal(err)
			}
			// Trust only this test's TLS server; production always uses system roots.
			s.client.Options().HTTPClient.(*http.Client).Transport = server.Client().Transport
			etag, err := s.VerifyUploaded(context.Background(), ObjectKey(uuid.New(), uuid.New()), u)
			if scenario == "valid" {
				if err != nil || etag != `"version-1"` {
					t.Fatalf("valid upload rejected: %v", err)
				}
			} else if err == nil {
				t.Fatalf("accepted %s object", scenario)
			}
			if scenario == "size" || scenario == "checksum" || scenario == "content-type" || scenario == "etag" {
				if !errors.Is(err, ErrInvalidObject) || reads != 0 {
					t.Fatal("invalid HEAD metadata must reject before reading")
				}
			}
		})
	}
}
