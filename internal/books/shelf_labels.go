package books

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type ShelfLabel struct {
	Target       string     `json:"target"`
	Label        *string    `json:"label"`
	CollectionID *uuid.UUID `json:"collection_id"`
	AutoShelve   bool       `json:"auto_shelve"`
}

func (r routes) listShelfLabels(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var labels []ShelfLabel
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, auth.Subject(ctx), req); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT target,label,collection_id,auto_shelve FROM shelf.shelf_labels
    WHERE space_id=$1 ORDER BY target`, spaceID)
		if err != nil {
			return err
		}
		labels, err = pgx.CollectRows(rows, pgx.RowToStructByPos[ShelfLabel])
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	if labels == nil {
		labels = []ShelfLabel{}
	}
	httpx.JSON(w, http.StatusOK, labels)
}

func (r routes) saveShelfLabel(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Revision     string              `json:"revision"`
		Target       string              `json:"target"`
		Label        nullable[string]    `json:"label"`
		CollectionID nullable[uuid.UUID] `json:"collection_id"`
		AutoShelve   *bool               `json:"auto_shelve"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	revision, ok := httpx.ParseVersion(input.Revision, true)
	if !ok || !validShelfBay.MatchString(validShelfRow.ReplaceAllString(input.Target, "")) {
		httpx.WriteError(w, req, httpx.Invalid("revision", "target"))
		return
	}
	if !input.Label.present || !input.CollectionID.present || input.AutoShelve == nil {
		httpx.WriteError(w, req, httpx.Invalid("label", "collection_id", "auto_shelve"))
		return
	}
	if input.Label.value != nil {
		label := strings.TrimSpace(*input.Label.value)
		if !httpx.ValidText(label, 32) {
			httpx.WriteError(w, req, httpx.Invalid("label"))
			return
		}
		input.Label.value = &label
	}
	if *input.AutoShelve && input.CollectionID.value == nil {
		httpx.WriteError(w, req, httpx.Invalid("collection_id"))
		return
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var current int64
		if err := tx.QueryRow(ctx, `SELECT revision FROM shelf.spaces WHERE id=$1`, spaceID).Scan(&current); err != nil {
			return err
		}
		if revision != current {
			return httpx.Stale(current)
		}
		if input.Label.value == nil && input.CollectionID.value == nil {
			_, err := tx.Exec(ctx, `DELETE FROM shelf.shelf_labels WHERE space_id=$1 AND target=$2`, spaceID, input.Target)
			return err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO shelf.shelf_labels (space_id,target,label,collection_id,auto_shelve)
    SELECT $1,$2,$3,$4,$5 WHERE $4::uuid IS NULL OR EXISTS
       (SELECT 1 FROM shelf.collections WHERE space_id=$1 AND id=$4)
    ON CONFLICT (space_id,target) DO UPDATE SET
      label=excluded.label, collection_id=excluded.collection_id, auto_shelve=excluded.auto_shelve`,
			spaceID, input.Target, input.Label.value, input.CollectionID.value, *input.AutoShelve)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.Invalid("collection_id")
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
