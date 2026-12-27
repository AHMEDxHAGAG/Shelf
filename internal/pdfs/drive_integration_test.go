package pdfs

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
)

type driveTransport func(*http.Request) (*http.Response, error)

func (f driveTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDriveMigrationMemberUploadAndRevocation(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()
	t.Setenv("DRIVE_TOKEN_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)))
	t.Setenv("DRIVE_CLIENT_SECRET", "test-secret")
	t.Setenv("VITE_DRIVE_CLIENT_ID", "test-client")
	t.Setenv("DRIVE_ORIGIN", "https://shelf.test")
	d := newDrive(f.database)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		// Remove only this fixture's synthetic Drive state so the rollback rehearsal can run.
		_, err := f.database.Exec(context.Background(), `DELETE FROM shelf.edition_pdfs;
 DELETE FROM shelf.drive_grants; DELETE FROM shelf.drive_spaces`)
		if err != nil {
			t.Error(err)
		}
	})
	in := makeTestUploadInput("dune.pdf", 123)
	badHash, manual := true, true
	grants, deletes, uploads := 0, 0, 0
	var badRange bool
	d.client.Transport = driveTransport(func(r *http.Request) (*http.Response, error) {
		status := 200
		body := "{}"
		headers := http.Header{}
		auth := r.Header.Get("Authorization")
		path := r.URL.Path
		if !strings.HasSuffix(path, "/about") && path != "/token" && auth != "Bearer creator" {
			t.Fatalf("wrong Google authorization for %s", path)
		}
		switch {
		case path == "/token":
			check(r.ParseForm())
			if r.Form.Get("grant_type") == "refresh_token" && r.Form.Get("refresh_token") != "offline-test" {
				t.Fatal("wrong credential")
			}
			body = `{"access_token":"creator","refresh_token":"offline-test"}`
		case path == "/drive/v3/about":
			body = `{"user":{"permissionId":"creator-id","emailAddress":"creator@example.test"}}`
			if auth == "Bearer reader" {
				body = `{"user":{"permissionId":"reader-id","emailAddress":"reader@example.test"}}`
			}
		case path == "/drive/v3/files":
			body = `{"id":"folder"}`
		case path == "/drive/v3/files/generateIds":
			body = fmt.Sprintf(`{"ids":["book%d"]}`, uploads)
		case path == "/upload/drive/v3/files":
			data, err := io.ReadAll(r.Body)
			check(err)
			if !bytes.Contains(data, []byte(`"parents":["folder"]`)) || r.Header.Get("X-Upload-Content-Length") != "123" {
				t.Fatal("unbound upload")
			}
			headers.Set("Location", googleUpload+"&upload_id=session")
			uploads++
		case strings.HasSuffix(path, "/permissions/reader-id"):
			if r.Method == "DELETE" {
				deletes++
			} else if !manual {
				status = 404
			}
		case strings.HasSuffix(path, "/permissions"):
			b, err := io.ReadAll(r.Body)
			check(err)
			if !bytes.Contains(b, []byte(`"role":"reader"`)) || !bytes.Contains(b, []byte("reader@example.test")) {
				t.Fatal("unexpected grant")
			}
			grants++
			body = `{"id":"reader-id"}`
		case r.URL.Query().Get("alt") == "media":
			if r.Header.Get("Range") != "bytes=0-4" {
				t.Fatal("server requested full PDF")
			}
			status = 206
			body = "%PDF-"
			headers.Set("Content-Range", "bytes 0-4/123")
			if badRange {
				headers.Set("Content-Range", "bytes 1-5/123")
			}
		case strings.HasPrefix(path, "/drive/v3/files/book"):
			digest := in.SHA256
			if badHash {
				digest = "bad"
			}
			body = fmt.Sprintf(`{"id":"%s","size":"123","sha256Checksum":"%s","mimeType":"application/pdf","parents":["folder"],"ownedByMe":true}`, strings.TrimPrefix(path, "/drive/v3/files/"), digest)
		default:
			t.Fatalf("unexpected Google URL %s", path)
		}
		return &http.Response{StatusCode: status, Header: headers, ContentLength: int64(len(body)), Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	a, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in)
	check(err)
	pdf, err := f.store.CommitUpload(ctx, a, "old", 120, 0)
	check(err)
	check(f.store.SavePosition(ctx, f.spaceID, f.bookID, f.editionID, pdf.ID, "reader", 34, nil))
	d.requireDrive = true
	req := setPathIDs(httptest.NewRequest("POST", "/pdf/upload-intent", nil), f.spaceID, f.bookID, f.editionID)
	rec := httptest.NewRecorder()
	(&Handler{drive: d, store: f.store, objects: &stubObjects{}}).HandleUploadIntent(rec, req)
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "connect Google Drive") {
		t.Fatal("unconnected spaces must not upload to legacy storage")
	}
	code := driveInput{Code: "code", Verifier: strings.Repeat("a", 43)}
	if _, err = d.action(ctx, f.spaceID, "reader", "connect", code); !errors.Is(err, httpx.Forbidden) {
		t.Fatalf("member connect: %v", err)
	}
	status, err := d.action(ctx, f.spaceID, "owner", "connect", code)
	check(err)
	if status.Remaining != 1 || status.Next == nil || status.Next.ID != pdf.ID {
		t.Fatal("missing migration candidate")
	}
	s, err := d.lookup(ctx, f.spaceID)
	check(err)
	if bytes.Contains(s.Credential, []byte("offline-test")) {
		t.Fatal("plaintext credential")
	}
	tampered := *s
	tampered.Folder = "another"
	if _, err = d.refresh(ctx, &tampered); err == nil {
		t.Fatal("accepted swapped credential")
	}
	book := driveInput{PDF: pdf.ID.String(), Token: "reader"}
	status, err = d.action(ctx, f.spaceID, "owner", "copy", book)
	check(err)
	if status.Upload == nil || strings.Contains(status.Upload.URL, "creator") {
		t.Fatal("invalid migration session")
	}
	if _, err = d.action(ctx, f.spaceID, "owner", "verify", book); err == nil {
		t.Fatal("accepted changed PDF")
	}
	meta, err := f.store.GetMetadata(ctx, f.spaceID, f.bookID, f.editionID, "reader")
	check(err)
	if meta.StorageETag != "old" {
		t.Fatal("original lost")
	}
	badHash = false
	status, err = d.action(ctx, f.spaceID, "owner", "copy", book)
	check(err)
	if status.Remaining != 0 || uploads != 1 {
		t.Fatal("retry created duplicate")
	}
	meta, err = f.store.GetMetadata(ctx, f.spaceID, f.bookID, f.editionID, "reader")
	check(err)
	if !meta.Drive || meta.StorageETag != "drive:book0" || meta.ID != pdf.ID || len(meta.Positions) != 1 || meta.Positions[0].Page != 34 {
		t.Fatal("lost PDF identity or page")
	}
	// The reader has only a Shelf session. No object store, Google sign-in,
	// file picker or new direct file grant is involved.
	mux := http.NewServeMux()
	Register(policy.Router{Mux: mux, DB: f.database, Subject: auth.Subject}, &Handler{store: f.store, drive: d})
	handler := auth.Authenticate(staticVerifier{}, mux)
	read := func(subject string, want int) {
		t.Helper()
		path := fmt.Sprintf("/api/v1/spaces/%s/books/%s/editions/%s/pdf/content?pdf_id=%s", f.spaceID, f.bookID, f.editionID, pdf.ID)
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+subject)
		req.Header.Set("Range", "bytes=0-4")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s: status %d, want %d: %s", subject, rec.Code, want, rec.Body)
		}
		if want == 206 && (rec.Body.String() != "%PDF-" || rec.Header().Get("X-Shelf-Pdf-Id") != pdf.ID.String() || rec.Header().Get("Content-Range") != "bytes 0-4/123" || strings.Contains(rec.Header().Get("ETag"), "book0")) {
			t.Fatal("unexpected Drive response")
		}
	}
	read("reader", 206)
	read("owner", 206)
	read("outsider", 404)
	badHash = true
	read("reader", 409)
	badHash = false
	badRange = true
	read("reader", 503)
	badRange = false
	if grants != 0 {
		t.Fatal("reading granted direct Drive access")
	}
	if _, err = d.action(ctx, f.spaceID, "outsider", "read", book); !errors.Is(err, httpx.Unavailable) {
		t.Fatalf("outsider: %v", err)
	}
	_, err = d.action(ctx, f.spaceID, "reader", "read", book)
	check(err)
	if grants != 0 {
		t.Fatal("changed private permission")
	}
	manual = false
	for i := 0; i < 2; i++ {
		status, err = d.action(ctx, f.spaceID, "reader", "read", book)
		check(err)
	}
	if grants != 1 || status.File != "book0" {
		t.Fatal("expected one grant")
	}
	_, err = f.database.Exec(ctx, `UPDATE shelf.members SET can_add_books=true WHERE user_id='reader'`)
	check(err)
	a, err = f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "reader", in)
	check(err)
	_, err = d.start(ctx, s, a.ID, in, nil)
	check(err)
	etag, err := d.verify(ctx, s, "book1", in)
	check(err)
	next, err := f.store.CommitUpload(ctx, a, etag, 120, 0)
	check(err)
	check(d.revoke(ctx, 5))
	if !next.Drive || deletes != 1 || next.UploadedBy != "reader" {
		t.Fatal("replacement did not revoke old grant or preserve uploader")
	}
	read("reader", 409)
	book.PDF = next.ID.String()
	_, err = d.action(ctx, f.spaceID, "reader", "read", book)
	check(err)
	_, err = f.database.Exec(ctx, `UPDATE shelf.books SET deleted_at=now(), deleted_by='owner'`)
	check(err)
	check(d.revoke(ctx, 5))
	if deletes != 2 {
		t.Fatal("trash did not revoke access")
	}
	_, err = f.database.Exec(ctx, `UPDATE shelf.books SET deleted_at=NULL, deleted_by=NULL`)
	check(err)
	_, err = d.action(ctx, f.spaceID, "reader", "read", book)
	check(err)
	_, err = f.database.Exec(ctx, `UPDATE shelf.members SET left_at=now() WHERE user_id='reader'`)
	check(err)
	check(d.revoke(ctx, 5))
	if deletes != 3 {
		t.Fatal("departure did not revoke access")
	}
	if _, err = d.action(ctx, f.spaceID, "reader", "read", book); err == nil {
		t.Fatal("departed member regained access")
	}
}

func TestDriveOwnershipCopiesBeforeChangingAuthority(t *testing.T) {
	f := pdfIntegrationDB(t)
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("DRIVE_TOKEN_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)))
	t.Setenv("DRIVE_CLIENT_SECRET", "secret")
	t.Setenv("VITE_DRIVE_CLIENT_ID", "client")
	t.Setenv("DRIVE_ORIGIN", "https://shelf.test")
	t.Cleanup(func() {
		_, err := f.database.Exec(context.Background(), `DELETE FROM shelf.edition_pdfs; DELETE FROM shelf.drive_grants; DELETE FROM shelf.drive_spaces`)
		if err != nil {
			t.Error(err)
		}
	})
	d := newDrive(f.database)
	in := makeTestUploadInput("book.pdf", 123)
	a, err := f.store.AdmitUpload(ctx, f.spaceID, f.bookID, f.editionID, "owner", in)
	check(err)
	src := driveSpace{Space: f.spaceID, Owner: "owner", Google: "creator", Folder: "original"}
	credential := d.vault.Seal(nil, nil, []byte("first"), src.binding())
	_, err = f.database.Exec(ctx, "INSERT INTO shelf.drive_spaces(space_id,owner_id,google_id,folder_id,credential) VALUES($1,'owner','creator','original',$2)", f.spaceID, credential)
	check(err)
	_, err = f.database.Exec(ctx, "INSERT INTO shelf.drive_files(attempt_id,file_id) VALUES($1,'old')", a.ID)
	check(err)
	pdf, err := f.store.CommitUpload(ctx, a, "drive:old", 120, 0)
	check(err)
	_, err = f.database.Exec(ctx, `INSERT INTO shelf.drive_transfers(space_id,owner_id,target_id,target_version,previous_action)
 SELECT space_id,'owner',user_id,version,'reader' FROM shelf.members WHERE space_id=$1 AND user_id='reader'`, f.spaceID)
	check(err)
	status, err := d.transfer(ctx, f.spaceID, "reader", transferRequest{})
	check(err)
	if status.Total != 1 || status.ID == "" {
		t.Fatal(status)
	}
	accept := transferRequest{Action: "accept", ID: status.ID, Code: "yes", Verifier: strings.Repeat("x", 43)}
	if _, err = d.transfer(ctx, f.spaceID, "owner", accept); !errors.Is(err, httpx.Forbidden) {
		t.Fatal("owner accepted own transfer")
	}
	if _, err = d.transfer(ctx, f.spaceID, "outsider", accept); err == nil {
		t.Fatal("outsider accepted transfer")
	}
	uploaded, fail := false, true
	d.client.Transport = driveTransport(func(r *http.Request) (*http.Response, error) {
		headers := http.Header{}
		path := r.URL.Path
		code := 200
		response := "{}"
		switch {
		case path == "/token":
			check(r.ParseForm())
			response = `{"access_token":"recipient","refresh_token":"second"}`
			if r.Form.Get("refresh_token") == "first" {
				response = `{"access_token":"creator"}`
			}
		case strings.HasSuffix(path, "/about"):
			response = `{"user":{"permissionId":"next","emailAddress":"other@example.test"}}`
		case path == "/drive/v3/files":
			response = `{"id":"destination"}`
		case strings.HasSuffix(path, "/generateIds"):
			response = `{"ids":["copy"]}`
		case path == "/upload/drive/v3/files":
			if r.Method == "PUT" {
				data, err := io.ReadAll(r.Body)
				check(err)
				if len(data) != 123 || !bytes.HasPrefix(data, []byte("%PDF-")) {
					t.Fatal("wrong upload")
				}
				if fail {
					code = 503
				} else {
					uploaded = true
				}
			} else {
				if r.Header.Get("Authorization") != "Bearer recipient" {
					t.Fatal("wrong destination credential")
				}
				headers.Set("Location", googleUpload+"&upload_id=session")
			}
		case r.URL.Query().Get("alt") == "media":
			if r.Header.Get("Range") != "" {
				response = "%PDF-"
				code = 206
			} else {
				if r.Header.Get("Authorization") != "Bearer creator" {
					t.Fatal("wrong source credential")
				}
				response = "%PDF-" + strings.Repeat("a", 118)
			}
		case strings.HasSuffix(path, "/old"), strings.HasSuffix(path, "/copy"):
			id, folder := "old", "original"
			if strings.HasSuffix(path, "/copy") {
				id, folder = "copy", "destination"
				if !uploaded {
					code = 404
				}
			}
			response = fmt.Sprintf(`{"id":"%s","size":"123","sha256Checksum":"%s","mimeType":"application/pdf","parents":["%s"],"ownedByMe":true}`, id, in.SHA256, folder)
		default:
			t.Fatalf("unexpected Drive operation %s", path)
		}
		return &http.Response{StatusCode: code, Header: headers, Body: io.NopCloser(strings.NewReader(response))}, nil
	})
	_, err = d.transfer(ctx, f.spaceID, "reader", accept)
	check(err)
	step := transferRequest{Action: "next", ID: status.ID}
	if _, err = d.transfer(ctx, f.spaceID, "reader", step); err == nil {
		t.Fatal("failed upload accepted")
	}
	current, err := d.lookup(ctx, f.spaceID)
	check(err)
	if current.Owner != "owner" || current.Suspended {
		t.Fatal("failed upload interrupted reading")
	}
	fail = false
	status, err = d.transfer(ctx, f.spaceID, "reader", step)
	check(err)
	if status.Copied != 1 || status.Finished {
		t.Fatal(status)
	}
	status, err = d.transfer(ctx, f.spaceID, "reader", step)
	check(err)
	if !status.Finished {
		t.Fatal(status)
	}
	current, err = d.lookup(ctx, f.spaceID)
	check(err)
	if current.Owner != "reader" || current.Suspended || current.Folder != "destination" {
		t.Fatal("wrong Drive after transfer")
	}
	meta, err := f.store.GetMetadata(ctx, f.spaceID, f.bookID, f.editionID, "owner")
	check(err)
	if meta.ID != pdf.ID || meta.StorageETag != "drive:copy" {
		t.Fatal("lost PDF identity")
	}
	if _, err = policy.Require(ctx, f.database, f.spaceID, "owner", policy.Manage); !errors.Is(err, httpx.Forbidden) {
		t.Fatal("former owner kept control")
	}
	_, err = policy.Require(ctx, f.database, f.spaceID, "reader", policy.Manage)
	check(err)
	if _, err = d.transfer(ctx, f.spaceID, "reader", step); err == nil {
		t.Fatal("replayed completed transfer")
	}
}
