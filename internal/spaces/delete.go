package spaces

import (
	"context"
	"net/http"
	"net/url"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/jackc/pgx/v5"
)

func (r routes) delete(w http.ResponseWriter, req *http.Request) {
	id, _ := httpx.PathUUID(req, "spaceId")
	query, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	values := query["revision"]
	if len(values) != 1 {
		httpx.WriteError(w, req, httpx.Invalid("revision"))
		return
	}
	revision, ok := httpx.ParseVersion(values[0], false)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("revision"))
		return
	}
	err = r.database.WithSpaceLock(req.Context(), id, func(ctx context.Context, tx pgx.Tx, current int64) error {
		if _, err := policy.RequireRoute(ctx, tx, id, auth.Subject(ctx), req); err != nil {
			return err
		}
		if current != revision {
			return httpx.Stale(current)
		}
		// Preserve durable object-deletion records before removing cover and PDF rows.
		// The cleanup ledgers deliberately have no FK to spaces and survive deletion.
		// Pending upload leases/expiries remain intact so cleanup cannot race an in-flight PUT.
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.cover_attempts
			(subject,space_id,started_at,lease_expires_at,blob_path,public_url,reserved_bytes,billed_ops,state,finished_at)
			SELECT uploader,space_id,created_at,clock_timestamp(),blob_path,public_url,bytes,1,'cleanup_needed',clock_timestamp()
			FROM shelf.covers WHERE space_id=$1
			ON CONFLICT (blob_path) DO UPDATE SET state='cleanup_needed',cover_id=NULL,
			public_url=EXCLUDED.public_url,finished_at=clock_timestamp()`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleanup_needed',cover_id=NULL,
			finished_at=clock_timestamp() WHERE space_id=$1 AND state IN ('pending','committed')`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts SET state='cleanup_needed',
			finished_at=clock_timestamp() WHERE space_id=$1 AND state IN ('pending','committed')`, id); err != nil {
			return err
		}
		// The active_owner FK is deferred; deleting the witness and space in this
		// transaction preserves its guarantee without weakening the schema.
		// Deleting edition_pdfs also fires edition_pdf_cleanup before editions/members are removed.
		for _, statement := range []string{
			"DELETE FROM shelf.pdf_annotations WHERE space_id=$1",
			"DELETE FROM shelf.chapter_checks WHERE space_id=$1",
			"DELETE FROM shelf.tracking WHERE space_id=$1",
			"DELETE FROM shelf.edition_pdfs WHERE space_id=$1",
			"DELETE FROM shelf.chapters WHERE edition_id IN (SELECT id FROM shelf.editions WHERE space_id=$1)",
			"DELETE FROM shelf.editions WHERE space_id=$1",
			"DELETE FROM shelf.books WHERE space_id=$1",
			"DELETE FROM shelf.covers WHERE space_id=$1",
			"DELETE FROM shelf.invites WHERE space_id=$1",
			"DELETE FROM shelf.presence_leases WHERE space_id=$1",
			"DELETE FROM shelf.members WHERE space_id=$1",
			"DELETE FROM shelf.spaces WHERE id=$1",
		} {
			if _, err := tx.Exec(ctx, statement, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
