package whiteboard

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Limit individual operations and response pages, not the whole notebook.
const maxPrivateElementBytes = 1 << 20

type privatePatch struct {
	Revision string            `json:"revision"`
	Elements []json.RawMessage `json:"elements"`
}
type privatePage struct {
	Revision string            `json:"revision"`
	Elements []json.RawMessage `json:"elements"`
	Next     string            `json:"next,omitempty"`
}

func (p privatePatch) valid() bool {
	if len(p.Elements) == 0 || len(p.Elements) > maxUpsertsPerRequest {
		return false
	}
	seen := make(map[string]bool)
	for _, raw := range p.Elements {
		var el map[string]json.RawMessage
		var id, kind string
		var removed bool
		if len(raw) > maxPrivateElementBytes || json.Unmarshal(raw, &el) != nil ||
			json.Unmarshal(el["id"], &id) != nil || !validElementID(id) || seen[id] || strings.Contains(string(raw), `\u0000`) {
			return false
		}
		seen[id] = true
		if b, exists := el["isDeleted"]; exists && json.Unmarshal(b, &removed) != nil {
			return false
		}
		if !removed {
			if json.Unmarshal(el["type"], &kind) != nil {
				return false
			}
			switch kind {
			case "rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "frame", "magicframe":
			default:
				return false
			}
		}
	}
	return true
}

func (r routes) privateBoard(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	bookID, err := httpx.PathUUID(req, "bookId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	after := req.URL.Query().Get("after")
	if after != "" && !validElementID(after) {
		httpx.WriteError(w, req, httpx.Invalid("after"))
		return
	}
	var patch privatePatch
	var expected int64
	if req.Method == http.MethodPatch {
		if err = httpx.DecodeJSONLimit(w, req, &patch, maxBodyBytes); err != nil {
			httpx.WriteError(w, req, err)
			return
		}
		var ok bool
		expected, ok = httpx.ParseVersion(patch.Revision, true)
		if !ok || !patch.valid() {
			httpx.WriteError(w, req, httpx.Invalid("elements"))
			return
		}
	}
	page := privatePage{Elements: []json.RawMessage{}}
	opts := pgx.TxOptions{IsoLevel: pgx.ReadCommitted}
	if req.Method == http.MethodGet {
		opts = pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	}
	err = r.database.Transaction(req.Context(), opts, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		if req.Method == http.MethodPatch && member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		var active bool
		if err := tx.QueryRow(ctx, `SELECT active FROM shelf.books WHERE id=$1 AND space_id=$2 AND active`, bookID, spaceID).Scan(&active); err != nil {
			return err
		}
		if req.Method == http.MethodGet {
			return page.read(ctx, tx, bookID, sub, after)
		}
		// No creator/editor override. The owner always comes from the authenticated session.
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.private_boards (space_id,book_id,user_id)
          VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, spaceID, bookID, sub); err != nil {
			return err
		}
		var current int64
		if err := tx.QueryRow(ctx, `SELECT revision FROM shelf.private_boards WHERE book_id=$1 AND user_id=$2 FOR UPDATE`, bookID, sub).Scan(&current); err != nil {
			return err
		}
		if current != expected {
			return httpx.Stale(current)
		}
		payload, err := json.Marshal(patch.Elements)
		if err != nil {
			return err
		}
		// Deletes are physical. The revision prevents stale clients resurrecting deleted notes.
		if _, err := tx.Exec(ctx, `WITH changes AS (
          SELECT el->>'id' AS id, el, COALESCE((el->>'isDeleted')::boolean,false) AS removed
          FROM jsonb_array_elements($3::jsonb) AS el
        ), removed AS (
          DELETE FROM shelf.private_board_elements WHERE book_id=$1 AND user_id=$2
            AND element_id IN (SELECT id FROM changes WHERE removed)
        )
        INSERT INTO shelf.private_board_elements (book_id,user_id,element_id,element_json)
          SELECT $1,$2,id,el FROM changes WHERE NOT removed
          ON CONFLICT (book_id,user_id,element_id) DO UPDATE SET element_json=EXCLUDED.element_json`, bookID, sub, string(payload)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.private_boards SET revision=revision+1 WHERE book_id=$1 AND user_id=$2`, bookID, sub); err != nil {
			return err
		}
		page.Revision = httpx.Version(current + 1)
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	// A page of code excerpts may contain many <, > and & characters. Avoid
	// expanding each one sixfold after applying the response size budget.
	w.Header().Set("Content-Type", "application/json")
	encoder := json.NewEncoder(w)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(page)
}

func (p *privatePage) read(ctx context.Context, tx pgx.Tx, bookID uuid.UUID, sub, after string) error {
	var revision int64
	if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT revision FROM shelf.private_boards WHERE book_id=$1 AND user_id=$2),0)`, bookID, sub).Scan(&revision); err != nil {
		return err
	}
	p.Revision = httpx.Version(revision)
	rows, err := tx.Query(ctx, `SELECT element_id,element_json FROM shelf.private_board_elements
      WHERE book_id=$1 AND user_id=$2 AND element_id>$3 ORDER BY element_id LIMIT $4`, bookID, sub, after, maxUpsertsPerRequest+1)
	if err != nil {
		return err
	}
	defer rows.Close()
	used := 0
	for rows.Next() {
		var id string
		var data json.RawMessage
		if err := rows.Scan(&id, &data); err != nil {
			return err
		}
		if len(p.Elements) == maxUpsertsPerRequest || (used+len(data) > maxBodyBytes && len(p.Elements) > 0) {
			p.Next = after
			break
		}
		p.Elements = append(p.Elements, data)
		after = id
		used += len(data)
	}
	return rows.Err()
}
