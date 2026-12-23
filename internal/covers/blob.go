package covers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const blobEndpoint = "https://blob.vercel-storage.com"

var (
	publicBlobHost = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.public\.blob\.vercel-storage\.com$`)
)

type BlobClient struct {
	token      string
	publicHost string
	endpoint   string
	http       *http.Client
}

func NewBlobClient(token, publicHost string) *BlobClient {
	return &BlobClient{
		token: strings.TrimSpace(token), publicHost: strings.ToLower(strings.TrimSpace(publicHost)),
		endpoint: blobEndpoint,
		http: &http.Client{
			Timeout:       20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

func (b *BlobClient) Ready() bool {
	return b != nil && b.token != "" && (b.publicHost == "" || publicBlobHost.MatchString(b.publicHost))
}

type blobObject struct {
	URL      string `json:"url"`
	Pathname string `json:"pathname"`
}

func (b *BlobClient) put(ctx context.Context, pathname string, jpeg []byte) (blobObject, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, b.endpoint+"/?"+url.Values{"pathname": {pathname}}.Encode(), bytes.NewReader(jpeg))
	if err != nil {
		return blobObject{}, err
	}
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("x-content-type", "image/jpeg")
	req.Header.Set("x-add-random-suffix", "0")
	req.Header.Set("x-allow-overwrite", "0")
	req.Header.Set("x-vercel-blob-access", "public")
	res, err := b.do(req)
	if err != nil {
		return blobObject{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return blobObject{}, fmt.Errorf("blob PUT returned HTTP %d", res.StatusCode)
	}
	const maxResponseBytes = 16 << 10
	body, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil {
		return blobObject{}, err
	}
	if len(body) > maxResponseBytes {
		return blobObject{}, errors.New("oversized blob PUT response")
	}
	var object blobObject
	if err := json.Unmarshal(body, &object); err != nil {
		return blobObject{}, errors.New("invalid blob PUT response")
	}
	publicURL, err := b.validateURL(object.URL)
	if err != nil {
		return blobObject{}, err
	}
	actual := strings.TrimPrefix(publicURL.Path, "/")
	if actual != pathname || (object.Pathname != "" && object.Pathname != actual) {
		return blobObject{}, errors.New("unexpected blob pathname")
	}
	object.Pathname = actual
	return object, nil
}

func (b *BlobClient) Delete(ctx context.Context, publicURL string) error {
	if _, err := b.validateURL(publicURL); err != nil {
		return err
	}
	return b.delete(ctx, publicURL)
}

// DeletePath deletes the exact key recorded before a cover upload.
func (b *BlobClient) DeletePath(ctx context.Context, path string) error {
	if !strings.HasPrefix(path, "covers/") || !strings.HasSuffix(path, ".jpg") {
		return errors.New("unexpected cover blob pathname")
	}
	return b.delete(ctx, path)
}

func (b *BlobClient) delete(ctx context.Context, target string) error {
	body, err := json.Marshal(struct {
		URLs []string `json:"urls"`
	}{[]string{target}})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.endpoint+"/delete", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := b.do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusNoContent {
		return fmt.Errorf("blob DELETE returned HTTP %d", res.StatusCode)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 16<<10))
	return nil
}

func (b *BlobClient) do(req *http.Request) (*http.Response, error) {
	if !b.Ready() {
		return nil, errors.New("blob storage is not configured")
	}
	req.Header.Set("Authorization", "Bearer "+b.token)
	req.Header.Set("x-api-version", "13")
	return b.http.Do(req)
}

func (b *BlobClient) validateURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.RawPath != "" ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || !publicBlobHost.MatchString(u.Host) ||
		(b.publicHost != "" && u.Host != b.publicHost) || len(u.Path) <= 1 {
		return nil, errors.New("unexpected public blob URL")
	}
	return u, nil
}
