package books

import (
	"context"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Save one stack section in physical order. The revision fences concurrent
// moves, additions and deletions, including previously auto-placed books.
func (r routes) arrange(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Revision string                 `json:"revision"`
		Section  *int                   `json:"section"`
		Rows     map[string][]uuid.UUID `json:"rows"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	revision, ok := httpx.ParseVersion(input.Revision, true)
	if !ok || input.Section == nil || *input.Section < 0 || len(input.Rows) == 0 {
		httpx.WriteError(w, req, httpx.Invalid("revision", "section", "rows"))
		return
	}
	var ids []string
	var bays, rows []string
	var positions []int16
	seen := map[uuid.UUID]bool{}
	for row, books := range input.Rows {
		bay := validShelfRow.ReplaceAllString(row, "")
		capacity := 18
		if strings.HasPrefix(bay, "west_") {
			capacity = 17
		}
		if !validShelfRow.MatchString(row) || !validShelfBay.MatchString(bay) || len(books) == 0 || len(books) > capacity {
			httpx.WriteError(w, req, httpx.Invalid("rows"))
			return
		}
		for i, id := range books {
			if seen[id] || id == uuid.Nil {
				httpx.WriteError(w, req, httpx.Invalid("rows"))
				return
			}
			seen[id] = true
			ids = append(ids, id.String())
			bays = append(bays, bay)
			rows = append(rows, row)
			positions = append(positions, int16(i))
		}
	}
	err = r.write(req, spaceID, func(ctx context.Context, tx pgx.Tx, _ policy.Member) error {
		var current int64
		var count int
		if err := tx.QueryRow(ctx, `SELECT revision,(SELECT count(*) FROM shelf.books WHERE space_id=$1 AND active) FROM shelf.spaces WHERE id=$1`, spaceID).Scan(&current, &count); err != nil {
			return err
		}
		if revision != current {
			return httpx.Stale(current)
		}
		// 16 bays of 90 plus 4 west bays of 85.
		const slots = 1780
		if *input.Section >= (count+slots-1)/slots || len(ids) != min(slots, count-*input.Section*slots) {
			return httpx.Invalid("rows")
		}
		var matched int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.books WHERE space_id=$1 AND active AND id=ANY($2::uuid[])`, spaceID, ids).Scan(&matched); err != nil {
			return err
		}
		if matched != len(ids) {
			return httpx.Invalid("rows")
		}
		_, err := tx.Exec(ctx, `UPDATE shelf.books b SET shelf_bay_id=p.bay,shelf_row_id=p.row_id,shelf_section=$2,shelf_position=p.pos,version=b.version+1
 FROM unnest($3::uuid[],$4::text[],$5::text[],$6::smallint[]) AS p(id,bay,row_id,pos)
 WHERE b.space_id=$1 AND b.active AND b.id=p.id AND
 (b.shelf_bay_id,b.shelf_row_id,b.shelf_section,b.shelf_position) IS DISTINCT FROM (p.bay,p.row_id,$2::integer,p.pos)`, spaceID, *input.Section, ids, bays, rows, positions)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
