package pdfs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/google/uuid"
)

// RunLiveCompatibilityCheck exercises the full private PDF storage contract
// against a configured S3-compatible bucket without weakening any integrity
// checks:
//  1. Presigned PUT with SHA-256 checksum, Content-Length, and If-None-Match: *
//  2. Conditional overwrite rejection on a duplicate PUT to the same key
//  3. VerifyUploaded (HEAD checksum/length/content-type/ETag + If-Match Range %PDF-)
//  4. ETag-pinned Range GET via GetRange
//  5. Denied anonymous unauthenticated GET (401/403)
//  6. Cleanup deletion via Delete
func (s *Storage) RunLiveCompatibilityCheck(ctx context.Context) (retErr error) {
	if s == nil {
		return errors.New("storage is not configured")
	}

	payload := []byte("%PDF-1.7\n% Shelf private storage compatibility probe\n%%EOF\n")
	digest := sha256.Sum256(payload)
	input := UploadInput{
		OriginalFilename: "compat-probe.pdf",
		ByteSize:         int64(len(payload)),
		SHA256:           hex.EncodeToString(digest[:]),
		LegalAttestation: true,
	}
	key := ObjectKey(uuid.New(), uuid.New())

	// Always attempt cleanup of the probe object if upload succeeded or may have succeeded.
	uploaded := false
	defer func() {
		if !uploaded {
			return
		}
		if delErr := s.Delete(context.WithoutCancel(ctx), key); delErr != nil && retErr == nil {
			retErr = fmt.Errorf("cleanup delete failed: %w", delErr)
		}
	}()

	signed, err := s.PresignUpload(ctx, key, input)
	if err != nil {
		return fmt.Errorf("presign upload: %w", err)
	}

	doPut := func() (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, signed.URL, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		req.ContentLength = int64(len(payload))
		for name, values := range signed.RequiredHeaders {
			for _, v := range values {
				req.Header.Add(name, v)
			}
		}
		if req.Header.Get("Content-Type") == "" {
			req.Header.Set("Content-Type", "application/pdf")
		}
		return s.httpClient.Do(req)
	}

	resp, err := doPut()
	if err != nil {
		return fmt.Errorf("presigned PUT: %w", err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("presigned PUT failed with HTTP %d", resp.StatusCode)
	}
	uploaded = true

	// Duplicate PUT must be rejected by If-None-Match: *
	dupResp, err := doPut()
	if err != nil {
		return fmt.Errorf("duplicate presigned PUT: %w", err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(dupResp.Body, 4096))
	dupResp.Body.Close()
	if dupResp.StatusCode >= 200 && dupResp.StatusCode < 300 {
		return fmt.Errorf("duplicate PUT unexpectedly succeeded with HTTP %d (If-None-Match: * not enforced)", dupResp.StatusCode)
	}

	// VerifyUploaded checks HEAD checksum, length, content-type, ETag, and If-Match %PDF- prefix.
	etag, err := s.VerifyUploaded(ctx, key, input)
	if err != nil {
		return fmt.Errorf("verify uploaded object: %w", err)
	}

	// Conditional Range GET pinned to verified ETag.
	body, contentLen, err := s.GetRange(ctx, key, etag, 0, 7)
	if err != nil {
		return fmt.Errorf("conditional Range GET: %w", err)
	}
	gotPrefix, readErr := io.ReadAll(io.LimitReader(body, 16))
	body.Close()
	if readErr != nil {
		return fmt.Errorf("read Range GET body: %w", readErr)
	}
	if contentLen != 8 || string(gotPrefix) != "%PDF-1.7" {
		return fmt.Errorf("unexpected Range GET result: len=%d body=%q", contentLen, string(gotPrefix))
	}

	// Verify anonymous unauthenticated read is denied.
	anonURL := s.anonymousObjectURL(key)
	anonReq, err := http.NewRequestWithContext(ctx, http.MethodGet, anonURL, nil)
	if err != nil {
		return fmt.Errorf("build anonymous GET request: %w", err)
	}
	anonResp, err := s.httpClient.Do(anonReq)
	if err != nil {
		return fmt.Errorf("anonymous GET probe: %w", err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(anonResp.Body, 4096))
	anonResp.Body.Close()
	if anonResp.StatusCode != http.StatusUnauthorized && anonResp.StatusCode != http.StatusForbidden {
		return fmt.Errorf("anonymous GET returned HTTP %d, expected 401 or 403 (bucket must be private)", anonResp.StatusCode)
	}

	return nil
}

func (s *Storage) anonymousObjectURL(key string) string {
	if s.endpoint != "" {
		return s.endpoint + "/" + s.bucket + "/" + key
	}
	return fmt.Sprintf("https://%s.s3.%s.amazonaws.com/%s", s.bucket, s.client.Options().Region, key)
}
