package whiteboard

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	DefaultBackgroundColor = "#fcfaf5"
	maxBodyBytes           = 2 << 20
	maxElementBytes        = 64 << 10
	maxUpsertsPerRequest   = 500
	maxElementsPerSpace    = 2000
	maxElementIDRunes      = 128
)

var hexColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type ElementRecord struct {
	ID           string          `json:"id"`
	CreatedBy    string          `json:"created_by"`
	Version      int32           `json:"version"`
	VersionNonce int64           `json:"version_nonce"`
	IsDeleted    bool            `json:"is_deleted"`
	Data         json.RawMessage `json:"data"`
}

type Snapshot struct {
	Revision        string          `json:"revision"`
	ResetRevision   string          `json:"reset_revision"`
	BackgroundColor string          `json:"background_color"`
	CanDeleteAny    bool            `json:"can_delete_any"`
	WriteLocked     bool            `json:"write_locked,omitempty"`
	Unchanged       bool            `json:"unchanged,omitempty"`
	Reset           bool            `json:"reset,omitempty"`
	Elements        []ElementRecord `json:"elements"`
	RejectedIDs     []string        `json:"rejected_ids,omitempty"`
}

var whiteboardLockedError = &httpx.Error{
	Status:  http.StatusForbidden,
	Code:    "whiteboard_locked",
	Message: "You are locked from editing the whiteboard.",
}

type ElementInput struct {
	ID           string          `json:"id"`
	Version      *int32          `json:"version"`
	VersionNonce *int64          `json:"version_nonce"`
	IsDeleted    *bool           `json:"is_deleted"`
	Data         json.RawMessage `json:"data"`
}

type routes struct {
	database *db.DB
}

func Register(mux policy.Registrar, database *db.DB) {
	r := routes{database: database}
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/books/{bookId}/whiteboard", r.privateBoard)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/books/{bookId}/whiteboard", r.privateBoard)
	mux.HandleFunc("GET /api/v1/spaces/{spaceId}/whiteboard", r.get)
	mux.HandleFunc("PATCH /api/v1/spaces/{spaceId}/whiteboard", r.patch)
	mux.HandleFunc("DELETE /api/v1/spaces/{spaceId}/whiteboard", r.clear)
}

func validElementID(id string) bool {
	if !utf8.ValidString(id) || strings.TrimSpace(id) == "" {
		return false
	}
	n := utf8.RuneCountInString(id)
	if n < 1 || n > maxElementIDRunes {
		return false
	}
	return strings.IndexFunc(id, unicode.IsControl) < 0
}

func normalizeElementData(in ElementInput) (json.RawMessage, bool) {
	raw := bytes.TrimSpace(in.Data)
	if len(raw) == 0 || len(raw) > maxElementBytes || raw[0] != '{' || !utf8.Valid(raw) {
		return nil, false
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil || obj == nil {
		return nil, false
	}
	// Keep server-validated metadata authoritative inside the stored Excalidraw element JSON.
	obj["id"] = in.ID
	obj["version"] = *in.Version
	obj["versionNonce"] = *in.VersionNonce
	obj["isDeleted"] = *in.IsDeleted
	encoded, err := json.Marshal(obj)
	if err != nil || len(encoded) > maxElementBytes {
		return nil, false
	}
	return json.RawMessage(encoded), true
}

func isNewerVersion(inVer int32, inNonce int64, inDeleted bool, curVer int32, curNonce int64, curDeleted bool) bool {
	if inVer > curVer {
		return true
	}
	if inVer < curVer {
		return false
	}
	if inDeleted && !curDeleted {
		return true
	}
	if !inDeleted && curDeleted {
		return false
	}
	return inNonce < curNonce
}

func canDeleteAny(member policy.Member) bool {
	return member.IsOwnerOrCoOwner() || member.Flags.Edit
}

func parseSinceRevision(req *http.Request) (*int64, error) {
	values := req.URL.Query()["since_revision"]
	if len(values) == 0 {
		return nil, nil
	}
	if len(values) > 1 {
		return nil, httpx.Invalid("since_revision")
	}
	v, ok := httpx.ParseVersion(values[0], true)
	if !ok {
		return nil, httpx.Invalid("since_revision")
	}
	return &v, nil
}

type boardMeta struct {
	backgroundColor string
	revision        int64
	resetRevision   int64
}

func loadMeta(ctx context.Context, q db.Queryer, spaceID uuid.UUID, lock bool) (boardMeta, error) {
	query := `SELECT background_color, revision, reset_revision FROM shelf.room_whiteboards WHERE space_id=$1`
	if lock {
		query += ` FOR UPDATE`
	}
	var meta boardMeta
	err := q.QueryRow(ctx, query, spaceID).Scan(&meta.backgroundColor, &meta.revision, &meta.resetRevision)
	if errors.Is(err, pgx.ErrNoRows) {
		return boardMeta{backgroundColor: DefaultBackgroundColor}, nil
	}
	return meta, err
}

func loadElements(ctx context.Context, q db.Queryer, spaceID uuid.UUID) ([]ElementRecord, error) {
	rows, err := q.Query(ctx, `SELECT element_id, created_by, element_version, element_version_nonce, is_deleted, element_json
		FROM shelf.room_whiteboard_elements
		WHERE space_id=$1
		ORDER BY updated_at ASC, element_id ASC`, spaceID)
	if err != nil {
		return nil, err
	}
	elements, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ElementRecord, error) {
		var rec ElementRecord
		err := row.Scan(&rec.ID, &rec.CreatedBy, &rec.Version, &rec.VersionNonce, &rec.IsDeleted, &rec.Data)
		return rec, err
	})
	if err != nil {
		return nil, err
	}
	if elements == nil {
		elements = []ElementRecord{}
	}
	return elements, nil
}

func (r routes) get(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sinceRev, err := parseSinceRevision(req)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		meta, err := loadMeta(ctx, tx, spaceID, false)
		if err != nil {
			return err
		}
		editorPlus := canDeleteAny(member)
		restrictions, err := policy.LoadRestriction(ctx, tx, spaceID, sub)
		if err != nil {
			return err
		}
		writeLocked := restrictions.IsWhiteboardLocked() || member.EffectiveRole() == policy.RoleGuest
		if sinceRev != nil && *sinceRev == meta.revision {
			snap = Snapshot{
				Revision:        httpx.Version(meta.revision),
				ResetRevision:   httpx.Version(meta.resetRevision),
				BackgroundColor: meta.backgroundColor,
				CanDeleteAny:    editorPlus,
				WriteLocked:     writeLocked,
				Unchanged:       true,
				Elements:        []ElementRecord{},
			}
			return nil
		}
		elements, err := loadElements(ctx, tx, spaceID)
		if err != nil {
			return err
		}
		snap = Snapshot{
			Revision:        httpx.Version(meta.revision),
			ResetRevision:   httpx.Version(meta.resetRevision),
			BackgroundColor: meta.backgroundColor,
			CanDeleteAny:    editorPlus,
			WriteLocked:     writeLocked,
			Reset:           sinceRev != nil && *sinceRev < meta.resetRevision,
			Elements:        elements,
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
}

func (r routes) patch(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		BackgroundColor *string        `json:"background_color"`
		Upserts         []ElementInput `json:"upserts"`
	}
	if err := httpx.DecodeJSONLimit(w, req, &input, maxBodyBytes); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if input.BackgroundColor != nil && !hexColorPattern.MatchString(*input.BackgroundColor) {
		httpx.WriteError(w, req, httpx.Invalid("background_color"))
		return
	}
	if len(input.Upserts) > maxUpsertsPerRequest {
		httpx.WriteError(w, req, httpx.Invalid("upserts"))
		return
	}

	normalized := make([]struct {
		in   ElementInput
		data json.RawMessage
	}, 0, len(input.Upserts))
	for _, el := range input.Upserts {
		if !validElementID(el.ID) || el.Version == nil || *el.Version < 0 || el.VersionNonce == nil || el.IsDeleted == nil {
			httpx.WriteError(w, req, httpx.Invalid("upserts"))
			return
		}
		data, ok := normalizeElementData(el)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("upserts"))
			return
		}
		normalized = append(normalized, struct {
			in   ElementInput
			data json.RawMessage
		}{in: el, data: data})
	}

	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		member, err := policy.RequireRoute(ctx, tx, spaceID, sub, req)
		if err != nil {
			return err
		}
		restrictions, err := policy.LoadRestriction(ctx, tx, spaceID, sub)
		if err != nil {
			return err
		}
		if restrictions.IsWhiteboardLocked() {
			return whiteboardLockedError
		}
		if member.EffectiveRole() == policy.RoleGuest {
			return httpx.Forbidden
		}
		editorPlus := canDeleteAny(member)
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.room_whiteboards (space_id) VALUES ($1) ON CONFLICT (space_id) DO NOTHING`, spaceID); err != nil {
			return err
		}
		meta, err := loadMeta(ctx, tx, spaceID, true)
		if err != nil {
			return err
		}

		// Load existing element metadata once under the space whiteboard row lock.
		type existingRow struct {
			createdBy    string
			version      int32
			versionNonce int64
			isDeleted    bool
		}
		existing := make(map[string]existingRow)
		rows, err := tx.Query(ctx, `SELECT element_id, created_by, element_version, element_version_nonce, is_deleted
			FROM shelf.room_whiteboard_elements WHERE space_id=$1`, spaceID)
		if err != nil {
			return err
		}
		activeCount := 0
		for rows.Next() {
			var id string
			var row existingRow
			if err := rows.Scan(&id, &row.createdBy, &row.version, &row.versionNonce, &row.isDeleted); err != nil {
				rows.Close()
				return err
			}
			existing[id] = row
			if !row.isDeleted {
				activeCount++
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		changed := false
		var rejected []string

		if input.BackgroundColor != nil {
			nextBg := strings.ToLower(*input.BackgroundColor)
			if nextBg != strings.ToLower(meta.backgroundColor) {
				if !editorPlus {
					rejected = append(rejected, "__background__")
				} else {
					meta.backgroundColor = nextBg
					changed = true
				}
			}
		}

		for _, item := range normalized {
			el := item.in
			cur, exists := existing[el.ID]
			if !exists {
				if *el.IsDeleted {
					continue
				}
				if activeCount >= maxElementsPerSpace {
					rejected = append(rejected, el.ID)
					continue
				}
				if _, err := tx.Exec(ctx, `INSERT INTO shelf.room_whiteboard_elements
						(space_id, element_id, created_by, element_json, element_version, element_version_nonce, is_deleted, updated_by, updated_at)
					VALUES ($1, $2, $3, $4::jsonb, $5, $6, false, $3, now())`,
					spaceID, el.ID, sub, string(item.data), *el.Version, *el.VersionNonce); err != nil {
					return err
				}
				existing[el.ID] = existingRow{
					createdBy:    sub,
					version:      *el.Version,
					versionNonce: *el.VersionNonce,
					isDeleted:    false,
				}
				activeCount++
				changed = true
				continue
			}

			// Exact replay of current state is a harmless no-op.
			if cur.version == *el.Version && cur.versionNonce == *el.VersionNonce && cur.isDeleted == *el.IsDeleted {
				continue
			}
			if !isNewerVersion(*el.Version, *el.VersionNonce, *el.IsDeleted, cur.version, cur.versionNonce, cur.isDeleted) {
				continue
			}
			if !editorPlus && cur.createdBy != sub {
				rejected = append(rejected, el.ID)
				continue
			}
			if _, err := tx.Exec(ctx, `UPDATE shelf.room_whiteboard_elements
				SET element_json=$3::jsonb,
					element_version=$4,
					element_version_nonce=$5,
					is_deleted=$6,
					updated_by=$7,
					updated_at=now()
				WHERE space_id=$1 AND element_id=$2`,
				spaceID, el.ID, string(item.data), *el.Version, *el.VersionNonce, *el.IsDeleted, sub); err != nil {
				return err
			}
			if cur.isDeleted && !*el.IsDeleted {
				activeCount++
			} else if !cur.isDeleted && *el.IsDeleted {
				activeCount--
			}
			existing[el.ID] = existingRow{
				createdBy:    cur.createdBy,
				version:      *el.Version,
				versionNonce: *el.VersionNonce,
				isDeleted:    *el.IsDeleted,
			}
			changed = true
		}

		if changed {
			meta.revision++
			if _, err := tx.Exec(ctx, `UPDATE shelf.room_whiteboards
				SET background_color=$2, revision=$3, updated_at=now()
				WHERE space_id=$1`,
				spaceID, meta.backgroundColor, meta.revision); err != nil {
				return err
			}
		}

		elements, err := loadElements(ctx, tx, spaceID)
		if err != nil {
			return err
		}
		snap = Snapshot{
			Revision:        httpx.Version(meta.revision),
			ResetRevision:   httpx.Version(meta.resetRevision),
			BackgroundColor: meta.backgroundColor,
			CanDeleteAny:    editorPlus,
			Elements:        elements,
			RejectedIDs:     rejected,
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
}

func (r routes) clear(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	sub := auth.Subject(req.Context())
	var snap Snapshot
	err = r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := policy.RequireRoute(ctx, tx, spaceID, sub, req); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO shelf.room_whiteboards (space_id) VALUES ($1) ON CONFLICT (space_id) DO NOTHING`, spaceID); err != nil {
			return err
		}
		meta, err := loadMeta(ctx, tx, spaceID, true)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM shelf.room_whiteboard_elements WHERE space_id=$1`, spaceID); err != nil {
			return err
		}
		meta.revision++
		meta.resetRevision = meta.revision
		meta.backgroundColor = DefaultBackgroundColor
		if _, err := tx.Exec(ctx, `UPDATE shelf.room_whiteboards
			SET background_color=$2, revision=$3, reset_revision=$3, updated_at=now()
			WHERE space_id=$1`,
			spaceID, meta.backgroundColor, meta.revision); err != nil {
			return err
		}
		snap = Snapshot{
			Revision:        httpx.Version(meta.revision),
			ResetRevision:   httpx.Version(meta.resetRevision),
			BackgroundColor: meta.backgroundColor,
			CanDeleteAny:    true,
			Reset:           true,
			Elements:        []ElementRecord{},
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, snap)
}
