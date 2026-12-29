package pdfs

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func epubFixture(t *testing.T, replace map[string]string) ([]byte, UploadInput) {
	t.Helper()
	contents := map[string]string{
		"mimetype":               epubMIME,
		"META-INF/container.xml": `<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>`,
		"OPS/package.opf":        `<package><manifest><item id="s" media-type="application/xhtml+xml" href="book.xhtml"/></manifest><spine><itemref idref="s"/></spine></package>`,
		"OPS/book.xhtml":         `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Winter Garden</p></body></html>`,
	}
	for name, value := range replace {
		contents[name] = value
	}
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for name, value := range contents {
		f, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write([]byte(value)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), UploadInput{"Shelf.EPUB", int64(buf.Len()), fmt.Sprintf("%x", sha256.Sum256(buf.Bytes())), true}
}

func TestEPUBValidation(t *testing.T) {
	raw, in := epubFixture(t, nil)
	if err := in.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := validateEPUB(bytes.NewReader(raw), in); err != nil {
		t.Fatal(err)
	}
	raw[10] ^= 1
	if validateEPUB(bytes.NewReader(raw), in) == nil {
		t.Fatal("changed object accepted")
	}
	for name, replace := range map[string]map[string]string{
		"mime":             {"mimetype": "application/zip"},
		"container":        {"META-INF/container.xml": "<container/>"},
		"empty spine":      {"OPS/package.opf": "<package/>"},
		"missing item":     {"OPS/package.opf": `<package><spine><itemref idref="x"/></spine></package>`},
		"external chapter": {"OPS/package.opf": `<package><manifest><item id="s" media-type="application/xhtml+xml" href="https://example.invalid/t.xhtml"/></manifest><spine><itemref idref="s"/></spine></package>`},
		"script":           {"OPS/book.xhtml": "<html><body><script>bad()</script></body></html>"},
		"traversal":        {"../text": "bad"},
		"overlong chapter": {"OPS/book.xhtml": "<html><body>" + strings.Repeat("X", 4<<20) + "</body></html>"},
		"archive limit":    {"OPS/big": strings.Repeat("X", 13<<20)},
	} {
		t.Run(name, func(t *testing.T) {
			b, input := epubFixture(t, replace)
			if err := validateEPUB(bytes.NewReader(b), input); err == nil {
				t.Fatal("invalid EPUB accepted")
			}
		})
	}
}

func TestEPUBStorageVerifiesPinnedArchive(t *testing.T) {
	raw, in := epubFixture(t, nil)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", fmt.Sprint(len(raw)))
		w.Header().Set("Content-Type", epubMIME)
		w.Header().Set("ETag", `"book"`)
		if r.Method == "HEAD" {
			w.Header().Set("x-amz-checksum-sha256", in.checksum())
			return
		}
		if r.Header.Get("If-Match") != `"book"` || r.Header.Get("Range") != "" {
			t.Error("expected version-pinned EPUB")
		}
		w.Write(raw)
	}))
	defer server.Close()
	store, err := NewStorage(StorageConfig{Bucket: "private", Region: "us-east-1", Endpoint: server.URL, AccessKeyID: "key", SecretAccessKey: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	store.client.Options().HTTPClient.(*http.Client).Transport = server.Client().Transport
	pdfKey := ObjectKey(uuid.New(), uuid.New())
	key := strings.TrimSuffix(pdfKey, ".pdf") + ".epub"
	if _, err := store.PresignUpload(t.Context(), pdfKey, in); err == nil {
		t.Fatal("MIME mismatch accepted")
	}
	signed, err := store.PresignUpload(t.Context(), key, in)
	if err != nil || signed.RequiredHeaders.Get("Content-Type") != epubMIME {
		t.Fatalf("EPUB not signed: %v", err)
	}
	etag, err := store.VerifyUploaded(t.Context(), key, in)
	if err != nil || etag != `"book"` {
		t.Fatalf("EPUB rejected: %v", err)
	}
}
