package pdfs

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/AHMEDxHAGAG/Shelf/internal/spaces"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type transferRequest struct {
	Action   string `json:"action"`
	ID       string `json:"id"`
	Code     string `json:"code"`
	Verifier string `json:"verifier"`
}

type transferStatus struct {
	ID        string `json:"id,omitempty"`
	Target    string `json:"target,omitempty"`
	Connected bool   `json:"connected"`
	Total     int    `json:"total"`
	Copied    int    `json:"copied"`
	Finished  bool   `json:"finished"`
}

type handoff struct {
	transferStatus
	owner, action, name string
	version             int64
	dest                driveSpace
}

func (h *Handler) driveTransfer(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	id, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in transferRequest
	if r.Method == "POST" {
		if h.drive == nil || r.Header.Get("Origin") != h.drive.origin {
			httpx.WriteError(w, r, httpx.Forbidden)
			return
		}
		if err = httpx.DecodeJSONLimit(w, r, &in, maxJSONBodyBytes); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if in.Action == "" || in.ID == "" {
			httpx.WriteError(w, r, httpx.Malformed)
			return
		}
	}
	if h.drive == nil || h.drive.vault == nil {
		httpx.WriteError(w, r, driveOffline)
		return
	}
	out, err := h.drive.transfer(r.Context(), id, auth.Subject(r.Context()), in)
	if err != nil {
		httpx.WriteError(w, r, policy.Missing(err))
		return
	}
	httpx.JSON(w, 200, out)
}

func (d *driveService) transfer(ctx context.Context, id uuid.UUID, sub string, in transferRequest) (transferStatus, error) {
	var t handoff
	empty := transferStatus{}
	err := d.db.QueryRow(ctx, `SELECT t.id::text,t.owner_id,t.target_id,t.target_version,t.previous_action,s.name,
 coalesce(t.google_id,''),coalesce(t.folder_id,''),t.credential,
 (SELECT count(*) FROM shelf.edition_pdfs WHERE space_id=t.space_id AND retiring_at IS NULL),
 (SELECT count(*) FROM shelf.drive_copies c JOIN shelf.edition_pdfs p ON p.id=c.pdf_id
   WHERE c.transfer_id=t.id AND c.verified AND p.retiring_at IS NULL AND p.storage_etag=c.original_etag)
 FROM shelf.drive_transfers t JOIN shelf.spaces s ON s.id=t.space_id AND s.owner_witness=t.owner_id
 JOIN shelf.members m ON m.space_id=t.space_id AND m.user_id=$2 AND m.left_at IS NULL
 WHERE t.space_id=$1 AND $2 IN (t.target_id,t.owner_id) AND t.expires_at>now()`, id, sub).Scan(&t.ID, &t.owner, &t.Target, &t.version, &t.action, &t.name, &t.dest.Google, &t.dest.Folder, &t.dest.Credential, &t.Total, &t.Copied)
	if errors.Is(err, pgx.ErrNoRows) && in.Action == "" {
		return empty, nil
	}
	if err != nil {
		return empty, err
	}
	t.Connected = t.dest.Folder != ""
	t.dest.Space, t.dest.Owner = id, t.Target
	if in.Action == "" {
		return t.transferStatus, nil
	}
	if in.ID != t.ID {
		return empty, httpx.Unavailable
	}
	if in.Action == "cancel" {
		_, err = d.db.Exec(ctx, "DELETE FROM shelf.drive_transfers WHERE id=$1", t.ID)
		return empty, err
	}
	if t.Target != sub {
		return empty, httpx.Forbidden
	}
	var active bool
	err = d.db.QueryRow(ctx, "SELECT EXISTS(SELECT FROM shelf.members WHERE space_id=$1 AND user_id=$2 AND version=$3 AND left_at IS NULL)", id, sub, t.version).Scan(&active)
	if err != nil {
		return empty, err
	}
	if !active {
		return empty, &httpx.Error{Status: 409, Code: "stale_version", Message: "Membership changed. Cancel and request a new transfer."}
	}
	src, err := d.lookup(ctx, id)
	if err != nil || src == nil || src.Suspended || src.Owner != t.owner {
		return empty, driveOffline
	}
	switch in.Action {
	case "accept":
		if t.Connected || len(in.Verifier) < 43 || len(in.Verifier) > 128 || in.Code == "" {
			return empty, httpx.Malformed
		}
		token, err := d.token(ctx, url.Values{"grant_type": {"authorization_code"}, "code": {in.Code}, "redirect_uri": {d.origin + "/drive-return.html"}, "code_verifier": {in.Verifier}})
		if err != nil || token.Refresh == "" {
			return empty, driveOffline
		}
		user, err := d.who(ctx, token.Access)
		if err != nil {
			return empty, err
		}
		if user.PermissionID == src.Google {
			return empty, &httpx.Error{Status: 409, Code: "identity_conflict", Message: "Use a different Drive account from the current owner."}
		}
		var folder struct{ ID string }
		err = d.call(ctx, token.Access, "POST", strings.TrimSuffix(googleFiles, "/"), map[string]string{"name": "Shelf · " + t.name, "mimeType": "application/vnd.google-apps.folder"}, &folder)
		if err != nil || !driveID.MatchString(folder.ID) {
			return empty, driveOffline
		}
		t.dest.Google, t.dest.Folder = user.PermissionID, folder.ID
		encrypted := d.vault.Seal(nil, nil, []byte(token.Refresh), t.dest.binding())
		tag, err := d.db.Exec(ctx, "UPDATE shelf.drive_transfers SET google_id=$2,folder_id=$3,credential=$4 WHERE id=$1 AND folder_id IS NULL AND expires_at>now()", t.ID, user.PermissionID, folder.ID, encrypted)
		if err != nil {
			return empty, err
		}
		if tag.RowsAffected() != 1 {
			return empty, httpx.Unavailable
		}
		t.Connected = true
	case "next":
		if !t.Connected {
			return empty, httpx.Forbidden
		}
		if t.Total > t.Copied {
			if err = d.copyToSuccessor(ctx, src, &t); err != nil {
				return empty, err
			}
			t.Copied++
		} else {
			if err = d.finishTransfer(ctx, &t); err != nil {
				return empty, err
			}
			t.Finished = true
		}
	default:
		return empty, httpx.Malformed
	}
	return t.transferStatus, nil
}

// One bounded PDF per request. Reuse the reserved Drive ID if the last
// response was lost. Never overwrite an existing file or delete originals.
func (d *driveService) copyToSuccessor(ctx context.Context, src *driveSpace, t *handoff) error {
	var pdf uuid.UUID
	var etag, file string
	var in UploadInput
	err := d.db.QueryRow(ctx, `SELECT p.id,p.storage_etag,p.original_filename,p.byte_size,p.sha256,coalesce(c.file_id,'')
 FROM shelf.edition_pdfs p LEFT JOIN shelf.drive_copies c ON c.transfer_id=$2 AND c.pdf_id=p.id
 WHERE p.space_id=$1 AND p.retiring_at IS NULL AND c.verified IS NOT TRUE ORDER BY p.id LIMIT 1`, src.Space, t.ID).Scan(&pdf, &etag, &in.OriginalFilename, &in.ByteSize, &in.SHA256, &file)
	if err != nil {
		return err
	}
	original, ok := strings.CutPrefix(etag, "drive:")
	if !ok || !driveID.MatchString(original) || in.ByteSize > MaxPDFBytes {
		return driveOffline
	}
	token, err := d.refresh(ctx, &t.dest)
	if err != nil {
		return err
	}
	if file == "" {
		var ids struct{ IDs []string }
		err = d.call(ctx, token, "GET", googleFiles+"generateIds?count=1&space=drive", nil, &ids)
		if err != nil || len(ids.IDs) != 1 || !driveID.MatchString(ids.IDs[0]) {
			return driveOffline
		}
		file = ids.IDs[0]
		if _, err = d.db.Exec(ctx, "INSERT INTO shelf.drive_copies(transfer_id,pdf_id,original_etag,file_id) VALUES($1,$2,$3,$4)", t.ID, pdf, etag, file); err != nil {
			return err
		}
	}
	if err = d.checkFile(ctx, &t.dest, token, file, in.ByteSize, in.SHA256, in.OriginalFilename); err != nil {
		sourceToken, err := d.refresh(ctx, src)
		if err != nil {
			return err
		}
		if err = d.checkFile(ctx, src, sourceToken, original, in.ByteSize, in.SHA256, in.OriginalFilename); err != nil {
			return err
		}
		session, err := d.uploadSession(ctx, &t.dest, token, file, in)
		if err != nil {
			return err
		}
		download, _ := http.NewRequestWithContext(ctx, "GET", googleFiles+original+"?alt=media", nil)
		download.Header.Set("Authorization", "Bearer "+sourceToken)
		client := *d.client
		client.Timeout = 45 * time.Second
		response, err := client.Do(download)
		if err != nil {
			return driveOffline
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			return driveOffline
		}
		put, err := http.NewRequestWithContext(ctx, "PUT", session.URL, io.LimitReader(response.Body, in.ByteSize))
		if err != nil {
			return driveOffline
		}
		put.ContentLength = in.ByteSize
		put.Header.Set("Content-Type", fileType(in.OriginalFilename))
		upload, err := client.Do(put)
		if err != nil {
			return driveOffline
		}
		upload.Body.Close()
		if upload.StatusCode < 200 || upload.StatusCode >= 300 {
			return driveOffline
		}
	}
	if _, err = d.verify(ctx, &t.dest, file, in); err != nil {
		return err
	}
	_, err = d.db.Exec(ctx, "UPDATE shelf.drive_copies SET verified=true WHERE transfer_id=$1 AND pdf_id=$2 AND file_id=$3", t.ID, pdf, file)
	return err
}

func (d *driveService) finishTransfer(ctx context.Context, t *handoff) error {
	id := t.dest.Space
	if _, err := d.refresh(ctx, &t.dest); err != nil {
		return err
	}
	// Legacy direct-reader grants must be removed with the old credential.
	if _, err := d.db.Exec(ctx, `UPDATE shelf.drive_grants SET revoke=true WHERE space_id=$1
 AND EXISTS(SELECT FROM shelf.drive_transfers WHERE id=$2 AND space_id=$1 AND expires_at>now())`, id, t.ID); err != nil {
		return err
	}
	if err := d.revokeFor(ctx, 8, &id); err != nil {
		return err
	}
	return d.db.WithSpaceLock(ctx, id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		// Serialize a simultaneous cancellation against the final commit.
		if _, err := tx.Exec(ctx, "SELECT id FROM shelf.drive_transfers WHERE id=$1 FOR UPDATE", t.ID); err != nil {
			return err
		}
		var valid bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM shelf.drive_transfers t JOIN shelf.spaces s ON s.id=t.space_id
       WHERE t.id=$2 AND t.space_id=$1 AND t.expires_at>now() AND s.owner_witness=t.owner_id AND t.folder_id=$3)
    AND NOT EXISTS(SELECT FROM shelf.drive_grants WHERE space_id=$1)
    AND NOT EXISTS(SELECT FROM shelf.pdf_upload_attempts WHERE space_id=$1 AND state='pending' AND expires_at>now())
    AND NOT EXISTS(SELECT FROM shelf.edition_pdfs p LEFT JOIN shelf.drive_copies c ON c.pdf_id=p.id AND c.transfer_id=$2
        WHERE p.space_id=$1 AND p.retiring_at IS NULL AND (c.verified IS NOT TRUE OR p.storage_etag<>c.original_etag))`, id, t.ID, t.dest.Folder).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return &httpx.Error{Status: 409, Code: "confirmation_required", Message: "Wait for uploads and old sharing permissions to finish, then resume."}
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.drive_spaces SET owner_id=$2,google_id=$3,folder_id=$4,credential=$5
     WHERE space_id=$1 AND owner_id=$6 AND NOT suspended`, id, t.Target, t.dest.Google, t.dest.Folder, t.dest.Credential, t.owner)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return httpx.Forbidden
		}
		if _, err = tx.Exec(ctx, `UPDATE shelf.drive_files f SET file_id=c.file_id,verified_at=now()
     FROM shelf.edition_pdfs p JOIN shelf.drive_copies c ON c.pdf_id=p.id
     WHERE f.attempt_id=p.attempt_id AND p.space_id=$1 AND c.transfer_id=$2 AND p.retiring_at IS NULL`, id, t.ID); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE shelf.edition_pdfs p SET storage_etag='drive:'||c.file_id
     FROM shelf.drive_copies c WHERE p.id=c.pdf_id AND c.transfer_id=$1 AND p.retiring_at IS NULL`, t.ID); err != nil {
			return err
		}
		if err = spaces.CompleteTransfer(ctx, tx, id, t.owner, t.Target, t.version, t.action); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "DELETE FROM shelf.drive_transfers WHERE id=$1", t.ID)
		return err
	})
}
