package pdfs

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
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
		_, err := NewStorage(StorageConfig{Bucket: "private-pdfs", Region: "us-east-1", Endpoint: endpoint, AccessKeyID: "key", SecretAccessKey: "secret"})
		if err == nil {
			t.Errorf("accepted endpoint %s", endpoint)
		}
	}
	if _, err := NewStorage(StorageConfig{}); err == nil {
		t.Fatal("accepted unconfigured storage")
	}
}

func clearStorageEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		"PDF_STORAGE_BUCKET",
		"PDF_STORAGE_REGION",
		"PDF_STORAGE_ENDPOINT",
		"PDF_STORAGE_ACCESS_KEY_ID",
		"PDF_STORAGE_SECRET_ACCESS_KEY",
		"PDF_STORAGE_SESSION_TOKEN",
		"AWS_ENDPOINT_URL_S3",
		"AWS_REGION",
		"AWS_ACCESS_KEY_ID",
		"AWS_SECRET_ACCESS_KEY",
		"AWS_SESSION_TOKEN",
		"DATABASE_URL",
		"BLOB_READ_WRITE_TOKEN",
		"BLOB_PUBLIC_HOST",
	} {
		t.Setenv(key, "")
	}
}

func TestStorageConfigFromEnvResolution(t *testing.T) {
	t.Run("unconfigured with DATABASE_URL, public Blob, and unrelated AWS creds without endpoint", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("DATABASE_URL", "postgres://user:pass@ep-test.us-east-2.aws.neon.tech/shelf")
		t.Setenv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_public_token")
		t.Setenv("BLOB_PUBLIC_HOST", "public.blob.vercel-storage.com")
		t.Setenv("AWS_REGION", "us-east-1")
		t.Setenv("AWS_ACCESS_KEY_ID", "unrelated-machine-key")
		t.Setenv("AWS_SECRET_ACCESS_KEY", "unrelated-machine-secret")
		t.Setenv("AWS_SESSION_TOKEN", "unrelated-session-token")

		if cfg, ok := StorageConfigFromEnv(); ok {
			t.Fatalf("expected unconfigured without explicit endpoint or PDF_STORAGE_*, got %+v", cfg)
		}
	})

	t.Run("neon AWS env vars with AWS_ENDPOINT_URL_S3 and default bucket matching neon.ts", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("AWS_ENDPOINT_URL_S3", "https://storage.us-east-2.aws.neon.tech")
		t.Setenv("AWS_REGION", "us-east-2")
		t.Setenv("AWS_ACCESS_KEY_ID", "neon-key-id")
		t.Setenv("AWS_SECRET_ACCESS_KEY", "neon-secret-key")
		t.Setenv("AWS_SESSION_TOKEN", "neon-session-token")

		cfg, ok := StorageConfigFromEnv()
		if !ok {
			t.Fatal("expected configured=true")
		}
		if cfg.Bucket != DefaultNeonPrivateBucket {
			t.Fatalf("Bucket = %q, want %q", cfg.Bucket, DefaultNeonPrivateBucket)
		}
		if cfg.Endpoint != "https://storage.us-east-2.aws.neon.tech" ||
			cfg.Region != "us-east-2" ||
			cfg.AccessKeyID != "neon-key-id" ||
			cfg.SecretAccessKey != "neon-secret-key" ||
			cfg.SessionToken != "neon-session-token" {
			t.Fatalf("unexpected Neon config: %+v", cfg)
		}

		// Verify neon.ts declares the exact same default bucket name.
		neonConfig, err := os.ReadFile("../../neon.ts")
		if err != nil {
			t.Fatalf("read neon.ts: %v", err)
		}
		if !strings.Contains(string(neonConfig), `"`+DefaultNeonPrivateBucket+`"`) {
			t.Fatalf("neon.ts does not declare default bucket %q", DefaultNeonPrivateBucket)
		}

		// Verify AWS_SESSION_TOKEN propagates into signed presigned URLs.
		s, err := NewStorage(cfg)
		if err != nil {
			t.Fatalf("NewStorage: %v", err)
		}
		put, err := s.PresignUpload(t.Context(), ObjectKey(uuid.New(), uuid.New()), uploadInput())
		if err != nil {
			t.Fatalf("PresignUpload: %v", err)
		}
		parsed, err := url.Parse(put.URL)
		if err != nil {
			t.Fatal(err)
		}
		if parsed.Query().Get("X-Amz-Security-Token") != "neon-session-token" {
			t.Fatalf("expected X-Amz-Security-Token in presigned URL, got %q", parsed.Query().Get("X-Amz-Security-Token"))
		}
	})

	t.Run("PDF_STORAGE_BUCKET overrides default Neon bucket", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("AWS_ENDPOINT_URL_S3", "https://storage.us-east-2.aws.neon.tech")
		t.Setenv("AWS_REGION", "us-east-2")
		t.Setenv("AWS_ACCESS_KEY_ID", "neon-key-id")
		t.Setenv("AWS_SECRET_ACCESS_KEY", "neon-secret-key")
		t.Setenv("PDF_STORAGE_BUCKET", "custom-private-bucket")

		cfg, ok := StorageConfigFromEnv()
		if !ok || cfg.Bucket != "custom-private-bucket" {
			t.Fatalf("got ok=%v cfg=%+v", ok, cfg)
		}
		if _, err := NewStorage(cfg); err != nil {
			t.Fatalf("NewStorage: %v", err)
		}
	})

	t.Run("explicit PDF_STORAGE_* overrides Neon AWS_* and does not leak AWS_SESSION_TOKEN", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("AWS_ENDPOINT_URL_S3", "https://storage.us-east-2.aws.neon.tech")
		t.Setenv("AWS_REGION", "us-east-2")
		t.Setenv("AWS_ACCESS_KEY_ID", "neon-key")
		t.Setenv("AWS_SECRET_ACCESS_KEY", "neon-secret")
		t.Setenv("AWS_SESSION_TOKEN", "neon-token")

		t.Setenv("PDF_STORAGE_BUCKET", "override-bucket")
		t.Setenv("PDF_STORAGE_REGION", "eu-central-1")
		t.Setenv("PDF_STORAGE_ENDPOINT", "https://override.objects.example")
		t.Setenv("PDF_STORAGE_ACCESS_KEY_ID", "override-key")
		t.Setenv("PDF_STORAGE_SECRET_ACCESS_KEY", "override-secret")

		cfg, ok := StorageConfigFromEnv()
		if !ok {
			t.Fatal("expected configured=true")
		}
		if cfg.Bucket != "override-bucket" ||
			cfg.Region != "eu-central-1" ||
			cfg.Endpoint != "https://override.objects.example" ||
			cfg.AccessKeyID != "override-key" ||
			cfg.SecretAccessKey != "override-secret" ||
			cfg.SessionToken != "" {
			t.Fatalf("unexpected override config: %+v", cfg)
		}

		t.Setenv("PDF_STORAGE_SESSION_TOKEN", "override-token")
		cfg, ok = StorageConfigFromEnv()
		if !ok || cfg.SessionToken != "override-token" {
			t.Fatalf("expected PDF_STORAGE_SESSION_TOKEN override, got %+v", cfg)
		}
	})

	t.Run("partial PDF_STORAGE_* without endpoint never falls back to AWS_*", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("PDF_STORAGE_BUCKET", "partial-bucket")
		t.Setenv("AWS_REGION", "us-east-1")
		t.Setenv("AWS_ACCESS_KEY_ID", "ambient-key")
		t.Setenv("AWS_SECRET_ACCESS_KEY", "ambient-secret")

		cfg, ok := StorageConfigFromEnv()
		if !ok {
			t.Fatal("expected partial config to report configured=true so startup rejects it")
		}
		if cfg.AccessKeyID != "" || cfg.SecretAccessKey != "" || cfg.Region != "" {
			t.Fatalf("must not read AWS_* without explicit endpoint: %+v", cfg)
		}
		if _, err := NewStorage(cfg); err == nil {
			t.Fatal("partial PDF_STORAGE_* config must fail closed")
		}
	})

	t.Run("partial Neon config with AWS_ENDPOINT_URL_S3 fails closed", func(t *testing.T) {
		clearStorageEnv(t)
		t.Setenv("AWS_ENDPOINT_URL_S3", "https://storage.us-east-2.aws.neon.tech")
		t.Setenv("AWS_REGION", "us-east-2")
		t.Setenv("AWS_ACCESS_KEY_ID", "neon-key")
		// Missing AWS_SECRET_ACCESS_KEY

		cfg, ok := StorageConfigFromEnv()
		if !ok {
			t.Fatal("expected configured=true")
		}
		if _, err := NewStorage(cfg); err == nil {
			t.Fatal("partial Neon config must fail closed")
		}
	})
}

func TestRunLiveCompatibilityCheckContract(t *testing.T) {
	var mu sync.Mutex
	objects := make(map[string]struct {
		body        []byte
		contentType string
		checksum    string
		etag        string
	})

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		isSigned := r.Header.Get("Authorization") != "" || r.URL.Query().Get("X-Amz-Signature") != ""
		if !isSigned {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		key := strings.TrimPrefix(r.URL.Path, "/shelf-private-pdfs/")
		mu.Lock()
		defer mu.Unlock()

		switch r.Method {
		case http.MethodPut:
			if r.Header.Get("If-None-Match") == "*" {
				if _, exists := objects[key]; exists {
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
			}
			body, _ := io.ReadAll(r.Body)
			sum := sha256.Sum256(body)
			b64 := base64.StdEncoding.EncodeToString(sum[:])
			objects[key] = struct {
				body        []byte
				contentType string
				checksum    string
				etag        string
			}{
				body:        body,
				contentType: r.Header.Get("Content-Type"),
				checksum:    b64,
				etag:        `"probe-etag-1"`,
			}
			w.Header().Set("ETag", `"probe-etag-1"`)
			w.WriteHeader(http.StatusOK)
		case http.MethodHead:
			obj, ok := objects[key]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(obj.body)))
			w.Header().Set("Content-Type", obj.contentType)
			w.Header().Set("ETag", obj.etag)
			w.Header().Set("x-amz-checksum-sha256", obj.checksum)
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			obj, ok := objects[key]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if r.Header.Get("If-Match") != obj.etag {
				w.WriteHeader(http.StatusPreconditionFailed)
				return
			}
			var start, end int
			if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &start, &end); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			slice := obj.body[start : end+1]
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(slice)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(slice)
		case http.MethodDelete:
			delete(objects, key)
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer server.Close()

	s, err := NewStorage(StorageConfig{
		Bucket:          DefaultNeonPrivateBucket,
		Region:          "us-east-2",
		Endpoint:        server.URL,
		AccessKeyID:     "test-key",
		SecretAccessKey: "test-secret",
	})
	if err != nil {
		t.Fatal(err)
	}
	s.httpClient.Transport = server.Client().Transport

	if err := s.RunLiveCompatibilityCheck(t.Context()); err != nil {
		t.Fatalf("RunLiveCompatibilityCheck: %v", err)
	}
	mu.Lock()
	remaining := len(objects)
	mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected probe object to be cleaned up, %d remaining", remaining)
	}
}

func TestLiveStorageCompatibility(t *testing.T) {
	if os.Getenv("SHELF_RUN_LIVE_PDF_STORAGE_CHECK") != "1" {
		t.Skip("set SHELF_RUN_LIVE_PDF_STORAGE_CHECK=1 with private PDF storage env vars to run live bucket compatibility check")
	}
	cfg, configured := StorageConfigFromEnv()
	if !configured {
		t.Fatal("private PDF storage env vars are not configured")
	}
	s, err := NewStorage(cfg)
	if err != nil {
		t.Fatalf("NewStorage: %v", err)
	}
	if err := s.RunLiveCompatibilityCheck(t.Context()); err != nil {
		t.Fatalf("RunLiveCompatibilityCheck: %v", err)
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
			s, err := NewStorage(StorageConfig{Bucket: "private-pdfs", Region: "us-east-1", Endpoint: server.URL, AccessKeyID: "key", SecretAccessKey: "secret"})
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
