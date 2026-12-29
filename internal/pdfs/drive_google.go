package pdfs

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const googleFiles = "https://www.googleapis.com/drive/v3/files/"
const googleUpload = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable"

var errDriveMissing = errors.New("missing Drive resource")
var driveID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,180}$`)
var driveOffline = &httpx.Error{Status: 503, Code: "temporarily_unavailable", Message: "Google Drive is unavailable. Ask the space creator to reconnect Drive or check available storage."}
var driveConflict = &httpx.Error{Status: 409, Code: "identity_conflict", Message: "Use the Google account originally connected to this space."}

type driveService struct {
	db                    *db.DB
	client                *http.Client
	appID, secret, origin string
	vault                 cipher.AEAD
	requireDrive          bool
	readMu                sync.Mutex
	lastRead              struct {
		binding, credential, token string
		until                      time.Time
	}
}

func newDrive(database *db.DB) *driveService {
	d := &driveService{
		db: database, appID: os.Getenv("VITE_DRIVE_CLIENT_ID"),
		secret: os.Getenv("DRIVE_CLIENT_SECRET"), origin: os.Getenv("DRIVE_ORIGIN"),
		requireDrive: strings.EqualFold(os.Getenv("DRIVE_REQUIRE_CONNECTION"), "true"),
		client:       &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	key, err := base64.StdEncoding.DecodeString(os.Getenv("DRIVE_TOKEN_KEY"))
	if err == nil && len(key) == 32 && d.appID != "" && d.secret != "" && d.origin != "" {
		block, _ := aes.NewCipher(key)
		d.vault, _ = cipher.NewGCMWithRandomNonce(block)
	}
	return d
}

type driveSpace struct {
	Space                 uuid.UUID
	Owner, Google, Folder string
	Credential            []byte
	Suspended             bool
}

func (s driveSpace) binding() []byte {
	return []byte(s.Space.String() + "\x00" + s.Owner + "\x00" + s.Google + "\x00" + s.Folder)
}

func (d *driveService) lookup(ctx context.Context, id uuid.UUID) (*driveSpace, error) {
	if d == nil {
		return nil, nil
	}
	s := &driveSpace{Space: id}
	err := d.db.QueryRow(ctx, `SELECT owner_id,google_id,folder_id,credential,suspended FROM shelf.drive_spaces WHERE space_id=$1`, id).Scan(&s.Owner, &s.Google, &s.Folder, &s.Credential, &s.Suspended)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil || d.vault == nil {
		return nil, driveOffline
	}
	return s, nil
}

type tokenPair struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
}

func (d *driveService) token(ctx context.Context, form url.Values) (tokenPair, error) {
	form.Set("client_id", d.appID)
	form.Set("client_secret", d.secret)
	req, err := http.NewRequestWithContext(ctx, "POST", "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode()))
	if err != nil {
		return tokenPair{}, driveOffline
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var t tokenPair
	if _, err = d.send(req, &t); err != nil || t.Access == "" {
		return tokenPair{}, driveOffline
	}
	return t, nil
}

func (d *driveService) refresh(ctx context.Context, s *driveSpace) (string, error) {
	secret, err := d.vault.Open(nil, nil, s.Credential, s.binding())
	if err != nil {
		return "", driveOffline
	}
	t, err := d.token(ctx, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {string(secret)}})
	return t.Access, err
}

// Never forward provider error bodies, bearer credentials or session URLs to logs.
func (d *driveService) send(req *http.Request, out any) (string, error) {
	res, err := d.client.Do(req)
	if err != nil {
		return "", driveOffline
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		if req.Method == "DELETE" {
			return "", nil
		}
		return "", errDriveMissing
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", driveOffline
	}
	if out != nil && json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(out) != nil {
		return "", driveOffline
	}
	return res.Header.Get("Location"), nil
}

func (d *driveService) call(ctx context.Context, token, method, path string, body, out any) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	if body == nil {
		raw = nil
	}
	req, err := http.NewRequestWithContext(ctx, method, path, bytes.NewReader(raw))
	if err != nil {
		return driveOffline
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	_, err = d.send(req, out)
	return err
}

type googleUser struct{ PermissionID, EmailAddress string }

func (d *driveService) who(ctx context.Context, token string) (googleUser, error) {
	var about struct{ User googleUser }
	err := d.call(ctx, token, "GET", "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)", nil, &about)
	if err != nil || !driveID.MatchString(about.User.PermissionID) || about.User.EmailAddress == "" {
		return googleUser{}, httpx.Forbidden
	}
	return about.User, nil
}

func (d *driveService) start(ctx context.Context, s *driveSpace, attempt uuid.UUID, in UploadInput, old *string) (SignedRequest, error) {
	if s.Suspended {
		return SignedRequest{}, driveOffline
	}
	token, err := d.refresh(ctx, s)
	if err != nil {
		return SignedRequest{}, err
	}
	var ids struct{ IDs []string }
	err = d.call(ctx, token, "GET", googleFiles+"generateIds?count=1&space=drive", nil, &ids)
	if err != nil || len(ids.IDs) != 1 || !driveID.MatchString(ids.IDs[0]) {
		return SignedRequest{}, driveOffline
	}
	id := ids.IDs[0]
	// Retrying a migration reuses the preallocated ID. A late PUT cannot replace
	// a verified file because sessions use files.create, never files.update.
	err = d.db.QueryRow(ctx, `INSERT INTO shelf.drive_files(attempt_id,file_id,original_etag)
 SELECT a.id,$2,$3 FROM shelf.pdf_upload_attempts a JOIN shelf.members m ON m.space_id=a.space_id
 JOIN shelf.drive_spaces d ON d.space_id=m.space_id AND NOT d.suspended WHERE a.id=$1 AND a.space_id=$4 AND m.user_id=$5 AND m.is_owner AND m.left_at IS NULL
 ON CONFLICT(attempt_id) DO UPDATE SET file_id=drive_files.file_id
 WHERE drive_files.original_etag IS NOT DISTINCT FROM excluded.original_etag AND drive_files.verified_at IS NULL
 RETURNING file_id`, attempt, id, old, s.Space, s.Owner).Scan(&id)
	if err != nil {
		return SignedRequest{}, policy.Missing(err)
	}
	return d.uploadSession(ctx, s, token, id, in)
}

func (d *driveService) uploadSession(ctx context.Context, s *driveSpace, token, id string, in UploadInput) (SignedRequest, error) {
	body, _ := json.Marshal(map[string]any{"id": id, "name": in.OriginalFilename, "parents": []string{s.Folder}, "mimeType": fileType(in.OriginalFilename)})
	req, _ := http.NewRequestWithContext(ctx, "POST", googleUpload, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json; charset=UTF-8")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Origin", d.origin)
	req.Header.Set("X-Upload-Content-Type", fileType(in.OriginalFilename))
	req.Header.Set("X-Upload-Content-Length", strconv.FormatInt(in.ByteSize, 10))
	raw, err := d.send(req, nil)
	u, parseErr := url.Parse(raw)
	if err != nil || parseErr != nil || u.Scheme != "https" || u.Host != "www.googleapis.com" || u.User != nil || u.Path != "/upload/drive/v3/files" || u.Query().Get("upload_id") == "" {
		return SignedRequest{}, driveOffline
	}
	return SignedRequest{URL: raw, RequiredHeaders: http.Header{"Content-Type": {fileType(in.OriginalFilename)}}, ExpiresAt: time.Now().UTC().Add(UploadLifetime)}, nil
}

func (d *driveService) verify(ctx context.Context, s *driveSpace, id string, in UploadInput) (string, error) {
	token, err := d.refresh(ctx, s)
	if err != nil {
		return "", err
	}
	if err := d.checkFile(ctx, s, token, id, in.ByteSize, in.SHA256, in.OriginalFilename); err != nil {
		return "", err
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", googleFiles+id+"?alt=media", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	if fileType(in.OriginalFilename) != epubMIME {
		req.Header.Set("Range", "bytes=0-4")
	}
	res, err := d.client.Do(req)
	if err != nil {
		return "", driveOffline
	}
	defer res.Body.Close()
	if fileType(in.OriginalFilename) == epubMIME {
		if res.StatusCode != http.StatusOK {
			return "", driveOffline
		}
		if err := validateEPUB(res.Body, in); err != nil {
			return "", err
		}
		return "drive:" + id, nil
	}
	if res.StatusCode != 206 {
		return "", driveOffline
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 6))
	if err != nil || string(b) != "%PDF-" {
		return "", ErrInvalidObject
	}
	return "drive:" + id, nil
}

func (d *driveService) checkFile(ctx context.Context, s *driveSpace, token, id string, size int64, sha, name string) error {
	var f struct {
		ID, Size, SHA256Checksum, MimeType string
		Trashed, OwnedByMe                 bool
		Parents                            []string
	}
	err := d.call(ctx, token, "GET", googleFiles+id+"?fields=id,size,sha256Checksum,mimeType,trashed,ownedByMe,parents", nil, &f)
	if err != nil {
		return driveOffline
	}
	if f.ID != id || !f.OwnedByMe || f.Trashed || len(f.Parents) != 1 || f.Parents[0] != s.Folder || f.MimeType != fileType(name) || f.Size != fmt.Sprint(size) || f.SHA256Checksum != sha {
		return ErrInvalidObject
	}
	return nil
}

// Reuse a short-lived credential across consecutive chunks on a warm instance.
// Every chunk still requires a current membership and an active connection.
// A reconnect or change of owner invalidates this single entry immediately.
func (d *driveService) readToken(ctx context.Context, s *driveSpace) (string, error) {
	binding := string(s.binding())
	d.readMu.Lock()
	if d.lastRead.binding == binding && d.lastRead.credential == string(s.Credential) && time.Now().Before(d.lastRead.until) {
		token := d.lastRead.token
		d.readMu.Unlock()
		return token, nil
	}
	d.readMu.Unlock()
	token, err := d.refresh(ctx, s)
	if err != nil {
		return "", err
	}
	d.readMu.Lock()
	d.lastRead.binding, d.lastRead.credential, d.lastRead.token, d.lastRead.until = binding, string(s.Credential), token, time.Now().Add(2*time.Minute)
	d.readMu.Unlock()
	return token, nil
}

var driveChanged = &httpx.Error{Status: http.StatusConflict, Code: "stale_version", Message: "This PDF changed in Drive. Ask the space creator to restore the original."}

// Only the server-selected live attachment can be read. Never send the
// creator's credentials, provider URLs or Google error responses to a member.
func (d *driveService) readRange(ctx context.Context, spaceID uuid.UUID, pdf storedPDF, start, end int64) (io.ReadCloser, int64, error) {
	id, ok := strings.CutPrefix(pdf.StorageETag, "drive:")
	if !ok || !driveID.MatchString(id) || start < 0 || end < start || end >= pdf.ByteSize || end-start+1 > MaxDeliveryChunkBytes {
		return nil, 0, driveOffline
	}
	s, err := d.lookup(ctx, spaceID)
	if err != nil || s == nil || s.Suspended {
		return nil, 0, driveOffline
	}
	token, err := d.readToken(ctx, s)
	if err != nil {
		return nil, 0, err
	}
	// Validate the owner, folder, size, MIME type and digest before serving
	// bytes, including on retry. The browser also verifies the assembled PDF.
	if err := d.checkFile(ctx, s, token, id, pdf.ByteSize, pdf.SHA256, pdf.OriginalFilename); err != nil {
		if errors.Is(err, ErrInvalidObject) {
			return nil, 0, driveChanged
		}
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, googleFiles+id+"?alt=media", nil)
	if err != nil {
		return nil, 0, driveOffline
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end))
	res, err := d.client.Do(req)
	if err != nil {
		return nil, 0, driveOffline
	}
	length := end - start + 1
	full := res.StatusCode == http.StatusOK && start == 0 && length == pdf.ByteSize
	partial := res.StatusCode == http.StatusPartialContent && res.Header.Get("Content-Range") == fmt.Sprintf("bytes %d-%d/%d", start, end, pdf.ByteSize)
	if (!full && !partial) || (res.ContentLength >= 0 && res.ContentLength != length) {
		res.Body.Close()
		return nil, 0, driveOffline
	}
	return res.Body, length, nil
}
