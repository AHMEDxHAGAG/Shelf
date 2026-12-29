package pdfs

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type driveInput struct {
	Code     string `json:"code"`
	Verifier string `json:"verifier"`
	PDF      string `json:"pdf_id"`
	Token    string `json:"access_token"`
}

type driveStatus struct {
	Connected bool           `json:"connected"`
	Remaining int            `json:"remaining"`
	Next      *EditionPDF    `json:"next,omitempty"`
	Book      string         `json:"book_id,omitempty"`
	Upload    *SignedRequest `json:"upload,omitempty"`
	File      string         `json:"file_id,omitempty"`
}

func (h *Handler) handleDrive(w http.ResponseWriter, r *http.Request) {
	setPrivatePDFHeaders(w)
	id, err := httpx.PathUUID(r, "spaceId")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d := h.drive
	if d == nil || d.vault == nil {
		if r.Method == "GET" && d != nil && d.db != nil {
			ctx, cancel := context.WithTimeout(r.Context(), db.Timeout)
			_, err := policy.Require(ctx, d.db, id, auth.Subject(ctx), policy.Manage)
			cancel()
			if err != nil {
				httpx.WriteError(w, r, policy.Missing(err))
				return
			}
		}
		httpx.WriteError(w, r, driveOffline)
		return
	}
	var in driveInput
	if r.Method == "POST" {
		if r.Header.Get("Origin") != d.origin {
			httpx.WriteError(w, r, httpx.Forbidden)
			return
		}
		if err = httpx.DecodeJSONLimit(w, r, &in, maxJSONBodyBytes); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	result, err := d.action(r.Context(), id, auth.Subject(r.Context()), r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:], in)
	if err != nil {
		httpx.WriteError(w, r, policy.Missing(err))
		return
	}
	httpx.JSON(w, 200, result)
}

func (d *driveService) action(ctx context.Context, id uuid.UUID, sub, action string, in driveInput) (driveStatus, error) {
	var out driveStatus
	cap := policy.Manage
	if action == "read" {
		cap = policy.Membership
	}
	// The policy router already checked POST membership. GET and direct
	// callers still authorize here. Mutations recheck under the space lock.
	member, checked := policy.MemberFromContext(ctx, id)
	if !checked || member.Profile.ID != sub || (cap == policy.Manage && !member.Owner) {
		if _, err := policy.Require(ctx, d.db, id, sub, cap); err != nil {
			return out, err
		}
	}
	s, err := d.lookup(ctx, id)
	if err != nil {
		return out, err
	}
	if s != nil && s.Suspended && action != "connect" {
		if action == "drive" && s.Owner == sub {
			return out, nil
		}
		return out, driveOffline
	}
	if action == "read" {
		if s == nil || in.Token == "" {
			return out, httpx.Unavailable
		}
		out.File, err = d.grant(ctx, s, sub, in)
		out.Connected = true
		return out, err
	}
	if s != nil && s.Owner != sub {
		return out, httpx.Forbidden
	}
	if action == "connect" {
		if err = d.connect(ctx, id, sub, s, in); err != nil {
			return out, err
		}
	} else if action == "copy" || action == "verify" {
		if s == nil {
			return out, httpx.Unavailable
		}
		if err = d.migrate(ctx, s, in.PDF, action == "verify", &out); err != nil {
			return out, err
		}
	} else if s == nil {
		return out, nil
	}
	out.Connected = true
	var pdf EditionPDF
	err = d.db.QueryRow(ctx, `SELECT count(*) OVER(),p.book_id::text,p.id,p.edition_id,p.original_filename,p.byte_size,
 p.page_count,p.printed_page_offset,p.sha256,p.uploaded_by,p.created_at FROM shelf.edition_pdfs p
 JOIN shelf.editions e ON e.id=p.edition_id
 WHERE p.space_id=$1 AND p.retiring_at IS NULL AND p.storage_etag NOT LIKE 'drive:%' AND e.book_active
 ORDER BY p.id LIMIT 1`, id).Scan(&out.Remaining, &out.Book, &pdf.ID, &pdf.EditionID, &pdf.OriginalFilename, &pdf.ByteSize, &pdf.PageCount, &pdf.PrintedPageOffset, &pdf.SHA256, &pdf.UploadedBy, &pdf.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	pdf.MaxChunkBytes = MaxDeliveryChunkBytes
	out.Next = &pdf
	return out, err
}

func (d *driveService) connect(ctx context.Context, id uuid.UUID, sub string, existing *driveSpace, in driveInput) error {
	if len(in.Verifier) < 43 || len(in.Verifier) > 128 || in.Code == "" {
		return httpx.Malformed
	}
	var name string
	if err := d.db.QueryRow(ctx, `SELECT name FROM shelf.spaces WHERE id=$1 AND (owner_witness=$2 OR EXISTS(
 SELECT 1 FROM shelf.drive_spaces WHERE space_id=$1 AND owner_id=$2))`, id, sub).Scan(&name); err != nil {
		return err
	}
	t, err := d.token(ctx, url.Values{"grant_type": {"authorization_code"}, "code": {in.Code}, "redirect_uri": {d.origin + "/drive-return.html"}, "code_verifier": {in.Verifier}})
	if err != nil || t.Refresh == "" {
		return driveOffline
	}
	user, err := d.who(ctx, t.Access)
	if err != nil {
		return err
	}
	s := driveSpace{Space: id, Owner: sub, Google: user.PermissionID}
	if existing != nil {
		if user.PermissionID != existing.Google {
			return driveConflict
		}
		s.Folder = existing.Folder
	} else {
		var folder struct{ ID string }
		err = d.call(ctx, t.Access, "POST", strings.TrimSuffix(googleFiles, "/"), map[string]string{"name": "Shelf · " + name, "mimeType": "application/vnd.google-apps.folder"}, &folder)
		if err != nil || !driveID.MatchString(folder.ID) {
			return driveOffline
		}
		s.Folder = folder.ID
	}
	sealed := d.vault.Seal(nil, nil, []byte(t.Refresh), s.binding())
	return d.db.WithSpaceLock(ctx, id, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		tag, err := tx.Exec(ctx, `INSERT INTO shelf.drive_spaces(space_id,owner_id,google_id,folder_id,credential)
 SELECT s.id,$2,$3,$4,$5 FROM shelf.spaces s JOIN shelf.members m ON m.space_id=s.id
 WHERE s.id=$1 AND m.user_id=$2 AND m.is_owner AND (s.owner_witness=$2 OR EXISTS(
 SELECT 1 FROM shelf.drive_spaces WHERE space_id=$1 AND owner_id=$2))
 ON CONFLICT(space_id) DO UPDATE SET credential=excluded.credential,suspended=false
 WHERE drive_spaces.owner_id=$2 AND drive_spaces.google_id=$3 AND drive_spaces.folder_id=$4`, id, sub, s.Google, s.Folder, sealed)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return driveConflict
		}
		return nil
	})
}

// Preserve the PDF primary key, all reader positions and private notes. The
// original object remains available for a controlled rollback after migration.
func (d *driveService) migrate(ctx context.Context, s *driveSpace, raw string, finish bool, out *driveStatus) error {
	id, ok := httpx.ParseUUID(raw)
	if !ok {
		return httpx.Invalid("pdf_id")
	}
	var a uploadAttempt
	var old, file string
	err := d.db.QueryRow(ctx, `SELECT p.attempt_id,p.original_filename,p.byte_size,p.sha256,p.storage_etag,coalesce(f.file_id,'')
 FROM shelf.edition_pdfs p JOIN shelf.editions e ON e.id=p.edition_id LEFT JOIN shelf.drive_files f ON f.attempt_id=p.attempt_id
 WHERE p.id=$1 AND p.space_id=$2 AND p.retiring_at IS NULL AND e.book_active AND p.storage_etag NOT LIKE 'drive:%'`, id, s.Space).Scan(&a.ID, &a.OriginalFilename, &a.ByteSize, &a.SHA256, &old, &file)
	if err != nil {
		return err
	}
	var etag string
	if !finish && file != "" {
		// The owner may have closed the window after PUT but before verification.
		if etag, err = d.verify(ctx, s, file, a.uploadInput()); err == nil {
			finish = true
		} else if errors.Is(err, ErrInvalidObject) {
			// A completed but incorrect file cannot be overwritten by files.create.
			// Leave it in the owner's Drive and reserve a new ID for the retry.
			if _, err = d.db.Exec(ctx, `DELETE FROM shelf.drive_files WHERE attempt_id=$1 AND file_id=$2 AND verified_at IS NULL AND original_etag=$3`, a.ID, file, old); err != nil {
				return err
			}
		}
	}
	if !finish {
		upload, err := d.start(ctx, s, a.ID, a.uploadInput(), &old)
		out.Upload = &upload
		return err
	}
	if file == "" {
		return httpx.Unavailable
	}
	if etag == "" {
		etag, err = d.verify(ctx, s, file, a.uploadInput())
	}
	if errors.Is(err, ErrInvalidObject) {
		return httpx.Invalid("file")
	}
	if err != nil {
		return err
	}
	return d.db.WithSpaceLock(ctx, s.Space, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.Require(ctx, tx, s.Space, s.Owner, policy.Manage); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.edition_pdfs SET storage_etag=$3 WHERE id=$1 AND storage_etag=$2 AND retiring_at IS NULL AND EXISTS (SELECT 1 FROM shelf.editions e WHERE e.id=edition_id AND e.book_active)`, id, old, etag)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return httpx.Unavailable
		}
		if _, err = tx.Exec(ctx, `UPDATE shelf.drive_files SET verified_at=now() WHERE attempt_id=$1`, a.ID); err != nil {
			return err
		}
		return db.BumpRevision(ctx, tx, s.Space)
	})
}

func (d *driveService) grant(ctx context.Context, s *driveSpace, sub string, in driveInput) (string, error) {
	id, ok := httpx.ParseUUID(in.PDF)
	if !ok {
		return "", httpx.Invalid("pdf_id")
	}
	user, err := d.who(ctx, in.Token)
	if err != nil {
		return "", err
	}
	var file string
	var needsShare bool
	err = d.db.WithSpaceLock(ctx, s.Space, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := policy.Require(ctx, tx, s.Space, sub, policy.Membership); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `SELECT substr(p.storage_etag,7) FROM shelf.edition_pdfs p JOIN shelf.editions e ON e.id=p.edition_id JOIN shelf.drive_spaces ds ON ds.space_id=p.space_id AND NOT ds.suspended
 WHERE p.id=$1 AND p.space_id=$2 AND p.retiring_at IS NULL AND p.storage_etag LIKE 'drive:%' AND e.book_active`, id, s.Space).Scan(&file)
		if err != nil {
			return err
		}
		if user.PermissionID == s.Google {
			return nil
		}
		if sub == s.Owner {
			return driveConflict
		}
		tag, err := tx.Exec(ctx, `INSERT INTO shelf.drive_grants(space_id,file_id,member_id,permission_id,pending_until)
 VALUES ($1,$2,$3,$4,now()+interval '1 minute') ON CONFLICT DO NOTHING`, s.Space, file, sub, user.PermissionID)
		if err != nil {
			return err
		}
		needsShare = tag.RowsAffected() == 1
		if !needsShare {
			var allowed bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM shelf.drive_grants WHERE file_id=$1 AND member_id=$2 AND permission_id=$3 AND NOT revoke AND pending_until IS NULL)`, file, sub, user.PermissionID).Scan(&allowed); err != nil {
				return err
			}
			if !allowed {
				return driveConflict
			}
		}
		return nil
	})
	if err != nil || !needsShare {
		return file, err
	}
	token, err := d.refresh(ctx, s)
	// Never take ownership of a permission the owner already granted manually.
	if err == nil {
		err = d.call(ctx, token, "GET", googleFiles+file+"/permissions/"+user.PermissionID+"?fields=id", nil, nil)
	}
	if !errors.Is(err, errDriveMissing) {
		done, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, dbErr := d.db.Exec(done, "DELETE FROM shelf.drive_grants WHERE file_id=$1 AND member_id=$2 AND NOT managed", file, sub)
		if err != nil {
			return "", err
		}
		return file, dbErr
	}
	tag, err := d.db.Exec(ctx, `UPDATE shelf.drive_grants SET managed=true WHERE file_id=$1 AND member_id=$2 AND NOT revoke AND pending_until>now()`, file, sub)
	if err != nil || tag.RowsAffected() != 1 {
		return "", httpx.Unavailable
	}
	var permission struct{ ID string }
	err = d.call(ctx, token, "POST", googleFiles+file+"/permissions?sendNotificationEmail=false", map[string]string{"type": "user", "role": "reader", "emailAddress": user.EmailAddress}, &permission)
	if err == nil && permission.ID != user.PermissionID {
		err = driveOffline
	}
	// A concurrent departure marks this row for removal even if Google was slow.
	done, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	var revoked bool
	dbErr := d.db.QueryRow(done, `UPDATE shelf.drive_grants SET pending_until=NULL,revoke=revoke OR $3
 WHERE file_id=$1 AND member_id=$2 RETURNING revoke`, file, sub, err != nil).Scan(&revoked)
	if dbErr != nil {
		return "", dbErr
	}
	if revoked {
		_ = d.revoke(done, 1)
		if err != nil {
			return "", err
		}
		return "", httpx.Unavailable
	}
	return file, nil
}

// Revocation records survive member, book and space deletion. Never delete
// owner files. Remove only viewer permissions assigned through Shelf.
func RevokeDrive(ctx context.Context, database *db.DB, limit int) error {
	if _, err := database.Exec(ctx, "DELETE FROM shelf.drive_transfers WHERE expires_at<=now()"); err != nil {
		return err
	}
	d := newDrive(database)
	if d.vault == nil {
		return nil
	}
	return d.revoke(ctx, limit)
}

func (d *driveService) revoke(ctx context.Context, limit int) error {
	return d.revokeFor(ctx, limit, nil)
}
func (d *driveService) revokeFor(ctx context.Context, limit int, scope *uuid.UUID) error {
	// Lease one permission at a time so overlapping workers cannot remove a fresh grant.
	var failure error
	for i := 0; i < limit; i++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		var space uuid.UUID
		var file, permission string
		var managed bool
		var lease time.Time
		err := d.db.QueryRow(ctx, `WITH candidates AS (
 SELECT file_id,permission_id FROM shelf.drive_grants
 WHERE ($1::uuid IS NULL OR space_id=$1) AND (revoke OR pending_until IS NOT NULL) AND (pending_until IS NULL OR pending_until<now())
 ORDER BY pending_until NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE shelf.drive_grants g SET revoke=true,pending_until=now()+interval '1 minute'
 FROM candidates c WHERE g.file_id=c.file_id AND g.permission_id=c.permission_id
 RETURNING g.space_id,g.file_id,g.permission_id,g.managed,g.pending_until `, scope).Scan(&space, &file, &permission, &managed, &lease)
		if errors.Is(err, pgx.ErrNoRows) {
			break
		}
		if err != nil {
			return err
		}
		if managed {
			s, err := d.lookup(ctx, space)
			if err != nil || s == nil {
				failure = driveOffline
				continue
			}
			token, err := d.refresh(ctx, s)
			if err == nil {
				err = d.call(ctx, token, "DELETE", googleFiles+file+"/permissions/"+permission, nil, nil)
			}
			if err != nil {
				failure = err
				continue
			}
		}
		if _, err = d.db.Exec(ctx, `DELETE FROM shelf.drive_grants WHERE file_id=$1 AND permission_id=$2 AND revoke AND pending_until=$3`, file, permission, lease); err != nil {
			return err
		}
	}
	if scope != nil {
		return failure
	}
	_, err := d.db.Exec(ctx, `UPDATE shelf.drive_spaces d SET credential=''::bytea WHERE suspended AND octet_length(credential)>0 AND NOT EXISTS(SELECT FROM shelf.drive_grants g WHERE g.space_id=d.space_id)`)
	if err != nil {
		return err
	}
	_, err = d.db.Exec(ctx, `DELETE FROM shelf.drive_spaces d WHERE NOT EXISTS(SELECT FROM shelf.spaces s WHERE s.id=d.space_id)
 AND NOT EXISTS(SELECT FROM shelf.drive_grants g WHERE g.space_id=d.space_id)`)
	return errors.Join(failure, err)
}
