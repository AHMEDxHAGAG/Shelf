package admin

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

type SpaceSummary struct {
	ID             uuid.UUID  `json:"id"`
	Name           string     `json:"name"`
	Revision       string     `json:"revision"`
	OwnerID        string     `json:"owner_id"`
	OwnerName      string     `json:"owner_name"`
	OwnerEmail     *string    `json:"owner_email"`
	MemberCount    int64      `json:"member_count"`
	BookCount      int64      `json:"book_count"`
	LivePDFs       int64      `json:"live_pdfs"`
	DrivePDFBytes  int64      `json:"drive_pdf_bytes"`
	S3PDFBytes     int64      `json:"s3_pdf_bytes"`
	DriveConnected bool       `json:"drive_connected"`
	OnlineUsers    int64      `json:"online_users"`
	LastActiveAt   *time.Time `json:"last_active_at"`
	CreatedAt      time.Time  `json:"created_at"`
	ArchivedAt     *time.Time `json:"archived_at"`
	ArchivedBy     *string    `json:"archived_by"`
}

type SpaceListResponse struct {
	Items      []SpaceSummary `json:"items"`
	NextCursor *string        `json:"next_cursor"`
}

type SpaceMemberEntry struct {
	UserID      string       `json:"user_id"`
	DisplayName string       `json:"display_name"`
	Email       *string      `json:"email"`
	AvatarURL   *string      `json:"avatar_url"`
	IsOwner     bool         `json:"is_owner"`
	Flags       policy.Flags `json:"flags"`
	JoinedAt    time.Time    `json:"joined_at"`
	LeftAt      *time.Time   `json:"left_at"`
	Version     string       `json:"version"`
	RoomSlot    *int         `json:"room_slot"`
}

type SpaceDetailResponse struct {
	Space   SpaceSummary       `json:"space"`
	Members []SpaceMemberEntry `json:"members"`
	Books   []BookSummary      `json:"books"`
}

const spaceSummarySelect = `SELECT
	s.id, s.name, s.revision::text, s.owner_witness,
	op.display_name, op.email,
	(SELECT count(*) FROM shelf.members m WHERE m.space_id = s.id AND m.left_at IS NULL),
	(SELECT count(*) FROM shelf.books b WHERE b.space_id = s.id AND b.active),
	(SELECT count(*) FROM shelf.edition_pdfs ep WHERE ep.space_id = s.id AND ep.retiring_at IS NULL),
	(SELECT coalesce(sum(ep.byte_size), 0) FROM shelf.edition_pdfs ep WHERE ep.space_id = s.id AND ep.retiring_at IS NULL AND ep.storage_etag LIKE 'drive:%'),
	(SELECT coalesce(sum(ep.byte_size), 0) FROM shelf.edition_pdfs ep WHERE ep.space_id = s.id AND ep.retiring_at IS NULL AND ep.storage_etag NOT LIKE 'drive:%'),
	EXISTS (SELECT 1 FROM shelf.drive_spaces ds WHERE ds.space_id = s.id AND NOT ds.suspended),
	(SELECT count(DISTINCT pl.user_id) FROM shelf.presence_leases pl WHERE pl.space_id = s.id AND pl.expires_at > now()),
	(SELECT max(ts) FROM (
		SELECT max(ae.created_at) AS ts FROM shelf.activity_events ae WHERE ae.space_id = s.id
		UNION ALL
		SELECT max(pl.updated_at) FROM shelf.presence_leases pl WHERE pl.space_id = s.id
		UNION ALL
		SELECT max(b.created_at) FROM shelf.books b WHERE b.space_id = s.id
	) activity),
	s.created_at, s.archived_at, s.archived_by
	FROM shelf.spaces s
	JOIN shelf.profiles op ON op.id = s.owner_witness`

func scanSpaceSummary(row pgx.Row) (SpaceSummary, error) {
	var s SpaceSummary
	err := row.Scan(
		&s.ID, &s.Name, &s.Revision, &s.OwnerID,
		&s.OwnerName, &s.OwnerEmail,
		&s.MemberCount, &s.BookCount, &s.LivePDFs, &s.DrivePDFBytes, &s.S3PDFBytes,
		&s.DriveConnected, &s.OnlineUsers, &s.LastActiveAt,
		&s.CreatedAt, &s.ArchivedAt, &s.ArchivedBy,
	)
	s.CreatedAt = s.CreatedAt.UTC()
	if s.LastActiveAt != nil {
		t := s.LastActiveAt.UTC()
		s.LastActiveAt = &t
	}
	if s.ArchivedAt != nil {
		t := s.ArchivedAt.UTC()
		s.ArchivedAt = &t
	}
	return s, err
}

func (r routes) listSpaces(w http.ResponseWriter, req *http.Request) {
	values, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	q, ok := cleanSearchQuery(values.Get("q"))
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("q"))
		return
	}
	status := values.Get("status")
	if status == "" {
		status = "all"
	}
	switch status {
	case "all", "active", "archived":
	default:
		httpx.WriteError(w, req, httpx.Invalid("status"))
		return
	}
	scope := httpx.CursorScope("admin_spaces", status, strings.ToLower(q))
	limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, 25, 100, scope)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var afterAt *time.Time
	afterID := uuid.Nil
	if hasCursor {
		parsedID, ok := httpx.ParseUUID(after.ID)
		if !ok {
			httpx.WriteError(w, req, httpx.Invalid("cursor"))
			return
		}
		at := after.At
		afterAt = &at
		afterID = parsedID
	}
	var pattern *string
	if q != "" {
		p := likePattern(q)
		pattern = &p
	}

	out := SpaceListResponse{Items: []SpaceSummary{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, spaceSummarySelect+`
			WHERE ($1::text IS NULL OR s.name ILIKE $1 ESCAPE '\' OR s.id::text ILIKE $1 ESCAPE '\' OR op.display_name ILIKE $1 ESCAPE '\' OR coalesce(op.email, '') ILIKE $1 ESCAPE '\')
			  AND ($2 = 'all'
			       OR ($2 = 'active' AND s.archived_at IS NULL)
			       OR ($2 = 'archived' AND s.archived_at IS NOT NULL))
			  AND ($3::timestamptz IS NULL OR (s.created_at, s.id) < ($3, $4))
			ORDER BY s.created_at DESC, s.id DESC
			LIMIT $5`, pattern, status, afterAt, afterID, limit+1)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (SpaceSummary, error) {
			return scanSpaceSummary(row)
		})
		if err != nil {
			return err
		}
		if len(items) > limit {
			items = items[:limit]
			last := items[len(items)-1]
			cur := httpx.EncodeCursor(httpx.PageCursor{
				Scope: scope,
				At:    last.CreatedAt,
				ID:    last.ID.String(),
			})
			out.NextCursor = &cur
		}
		out.Items = items
		return nil
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func loadSpaceDetail(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) (SpaceDetailResponse, error) {
	detail := SpaceDetailResponse{
		Members: []SpaceMemberEntry{},
		Books:   []BookSummary{},
	}
	space, err := scanSpaceSummary(tx.QueryRow(ctx, spaceSummarySelect+" WHERE s.id = $1", spaceID))
	if err != nil {
		return detail, policy.Missing(err)
	}
	detail.Space = space

	mRows, err := tx.Query(ctx, `SELECT m.user_id, p.display_name, p.email, p.avatar_url, m.is_owner,
			m.can_add_books, m.can_edit_books, m.can_delete_books, m.can_invite, m.can_track_progress,
			m.joined_at, m.left_at, m.version::text, m.room_slot
		FROM shelf.members m
		JOIN shelf.profiles p ON p.id = m.user_id
		WHERE m.space_id = $1
		ORDER BY (m.left_at IS NOT NULL), m.is_owner DESC, m.joined_at ASC, m.user_id ASC`, spaceID)
	if err != nil {
		return detail, err
	}
	detail.Members, err = pgx.CollectRows(mRows, func(row pgx.CollectableRow) (SpaceMemberEntry, error) {
		var m SpaceMemberEntry
		err := row.Scan(
			&m.UserID, &m.DisplayName, &m.Email, &m.AvatarURL, &m.IsOwner,
			&m.Flags.Add, &m.Flags.Edit, &m.Flags.Trash, &m.Flags.Invite, &m.Flags.Track,
			&m.JoinedAt, &m.LeftAt, &m.Version, &m.RoomSlot,
		)
		m.JoinedAt = m.JoinedAt.UTC()
		if m.LeftAt != nil {
			t := m.LeftAt.UTC()
			m.LeftAt = &t
		}
		return m, err
	})
	if err != nil {
		return detail, err
	}

	bRows, err := tx.Query(ctx, bookSummarySelect+`
		WHERE b.space_id = $1
		ORDER BY b.created_at DESC, b.id DESC
		LIMIT 200`, spaceID)
	if err != nil {
		return detail, err
	}
	detail.Books, err = pgx.CollectRows(bRows, func(row pgx.CollectableRow) (BookSummary, error) {
		return scanBookSummary(row)
	})
	return detail, err
}

func (r routes) getSpace(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var detail SpaceDetailResponse
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		detail, err = loadSpaceDetail(ctx, tx, spaceID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, detail)
}

type adminMemberUpdate struct {
	UserID string        `json:"user_id"`
	Action string        `json:"action"` // "upsert" | "remove"
	Flags  *policy.Flags `json:"flags"`
}

func assignFreeRoomSlot(ctx context.Context, tx pgx.Tx, spaceID uuid.UUID) (*int, error) {
	var slot *int
	err := tx.QueryRow(ctx, `SELECT gs::int
		FROM generate_series(0, 19) gs
		WHERE NOT EXISTS (
			SELECT 1 FROM shelf.members m
			WHERE m.space_id = $1 AND m.left_at IS NULL AND m.room_slot = gs
		)
		ORDER BY gs
		LIMIT 1`, spaceID).Scan(&slot)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return slot, err
}

func (r routes) updateSpace(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var input struct {
		Name            *string             `json:"name"`
		Archived        *bool               `json:"archived"`
		TransferOwnerTo *string             `json:"transfer_owner_to"`
		MemberUpdates   []adminMemberUpdate `json:"member_updates"`
		Reason          string              `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	reason, okReason := cleanOptionalText(input.Reason, maxReasonRunes)
	if !okReason {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	if input.Name != nil && !httpx.ValidText(*input.Name, 120) {
		httpx.WriteError(w, req, httpx.Invalid("name"))
		return
	}
	if input.TransferOwnerTo != nil && !httpx.ValidText(*input.TransferOwnerTo, 256) {
		httpx.WriteError(w, req, httpx.Invalid("transfer_owner_to"))
		return
	}
	if len(input.MemberUpdates) > 50 {
		httpx.WriteError(w, req, httpx.Invalid("member_updates"))
		return
	}
	for _, mu := range input.MemberUpdates {
		if !httpx.ValidText(mu.UserID, 256) || (mu.Action != "upsert" && mu.Action != "remove") {
			httpx.WriteError(w, req, httpx.Invalid("member_updates"))
			return
		}
	}

	actor := auth.Subject(req.Context())
	var detail SpaceDetailResponse
	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		meta := map[string]any{}
		changed := false

		if input.Name != nil {
			nextName := strings.TrimSpace(*input.Name)
			var prevName string
			if err := tx.QueryRow(ctx, "SELECT name FROM shelf.spaces WHERE id = $1", spaceID).Scan(&prevName); err != nil {
				return err
			}
			if nextName != prevName {
				if _, err := tx.Exec(ctx, "UPDATE shelf.spaces SET name = $2 WHERE id = $1", spaceID, nextName); err != nil {
					return err
				}
				meta["name_from"] = prevName
				meta["name_to"] = nextName
				changed = true
			}
		}

		if input.Archived != nil {
			if *input.Archived {
				tag, err := tx.Exec(ctx, `UPDATE shelf.spaces SET archived_at = coalesce(archived_at, now()), archived_by = coalesce(archived_by, $2)
					WHERE id = $1 AND archived_at IS NULL`, spaceID, actor)
				if err != nil {
					return err
				}
				if tag.RowsAffected() == 1 {
					meta["archived"] = true
					changed = true
				}
			} else {
				tag, err := tx.Exec(ctx, `UPDATE shelf.spaces SET archived_at = NULL, archived_by = NULL
					WHERE id = $1 AND archived_at IS NOT NULL`, spaceID)
				if err != nil {
					return err
				}
				if tag.RowsAffected() == 1 {
					meta["archived"] = false
					changed = true
				}
			}
		}

		if len(input.MemberUpdates) > 0 {
			applied := make([]map[string]any, 0, len(input.MemberUpdates))
			for _, mu := range input.MemberUpdates {
				var targetExists bool
				if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.profiles WHERE id = $1)", mu.UserID).Scan(&targetExists); err != nil {
					return err
				}
				if !targetExists {
					return httpx.Unavailable
				}
				var isCurrentOwner bool
				var leftAt *time.Time
				err := tx.QueryRow(ctx, `SELECT is_owner, left_at FROM shelf.members WHERE space_id = $1 AND user_id = $2 FOR UPDATE`,
					spaceID, mu.UserID).Scan(&isCurrentOwner, &leftAt)
				hasRow := err == nil
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
				if mu.Action == "remove" {
					if !hasRow || leftAt != nil {
						continue
					}
					if isCurrentOwner {
						return &httpx.Error{
							Status:  http.StatusConflict,
							Code:    "last_owner",
							Message: "Transfer primary ownership before removing the space owner.",
						}
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.members
						SET left_at = now(), room_slot = NULL, is_owner = false,
						    can_add_books = false, can_edit_books = false, can_delete_books = false,
						    can_invite = false, can_track_progress = false, version = version + 1
						WHERE space_id = $1 AND user_id = $2`, spaceID, mu.UserID); err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE space_id = $1 AND user_id = $2", spaceID, mu.UserID); err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.invites SET revoked_at = now()
						WHERE space_id = $1 AND creator = $2 AND revoked_at IS NULL AND expires_at > clock_timestamp() AND uses < max_uses`,
						spaceID, mu.UserID); err != nil {
						return err
					}
					applied = append(applied, map[string]any{"user_id": mu.UserID, "action": "removed"})
					changed = true
					continue
				}

				// upsert
				if isCurrentOwner && hasRow && leftAt == nil {
					// Primary owners retain all five capabilities.
					continue
				}
				flags := policy.Flags{Add: true, Edit: true, Trash: true, Invite: true, Track: true}
				if mu.Flags != nil {
					flags = *mu.Flags
				}
				if !hasRow {
					slot, err := assignFreeRoomSlot(ctx, tx, spaceID)
					if err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `INSERT INTO shelf.members
						(space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress, room_slot)
						VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8)`,
						spaceID, mu.UserID, flags.Add, flags.Edit, flags.Trash, flags.Invite, flags.Track, slot); err != nil {
						return err
					}
				} else {
					var slot *int
					if leftAt != nil {
						slot, err = assignFreeRoomSlot(ctx, tx, spaceID)
						if err != nil {
							return err
						}
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.members
						SET left_at = NULL,
						    room_slot = CASE WHEN left_at IS NOT NULL THEN $8 ELSE room_slot END,
						    can_add_books = $3, can_edit_books = $4, can_delete_books = $5,
						    can_invite = $6, can_track_progress = $7, version = version + 1
						WHERE space_id = $1 AND user_id = $2`,
						spaceID, mu.UserID, flags.Add, flags.Edit, flags.Trash, flags.Invite, flags.Track, slot); err != nil {
						return err
					}
					if !flags.Invite {
						if _, err := tx.Exec(ctx, `UPDATE shelf.invites SET revoked_at = now()
							WHERE space_id = $1 AND creator = $2 AND revoked_at IS NULL AND expires_at > clock_timestamp() AND uses < max_uses`,
							spaceID, mu.UserID); err != nil {
							return err
						}
					}
				}
				applied = append(applied, map[string]any{"user_id": mu.UserID, "action": "upserted", "flags": flags})
				changed = true
			}
			if len(applied) > 0 {
				meta["member_updates"] = applied
			}
		}

		if input.TransferOwnerTo != nil {
			target := strings.TrimSpace(*input.TransferOwnerTo)
			var currentOwner string
			if err := tx.QueryRow(ctx, "SELECT owner_witness FROM shelf.spaces WHERE id = $1", spaceID).Scan(&currentOwner); err != nil {
				return err
			}
			if target != currentOwner {
				var driveConnected bool
				if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.drive_spaces WHERE space_id = $1)", spaceID).Scan(&driveConnected); err != nil {
					return err
				}
				if driveConnected {
					return &httpx.Error{
						Status:  http.StatusConflict,
						Code:    "confirmation_required",
						Message: "This space uses Google Drive storage. Ownership must transfer with Drive custodian consent.",
					}
				}
				var profileExists bool
				if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.profiles WHERE id = $1)", target).Scan(&profileExists); err != nil {
					return err
				}
				if !profileExists {
					return httpx.Unavailable
				}
				// Ensure target has an active membership row before switching owner_witness.
				var hasRow bool
				var leftAt *time.Time
				err := tx.QueryRow(ctx, "SELECT true, left_at FROM shelf.members WHERE space_id = $1 AND user_id = $2 FOR UPDATE", spaceID, target).Scan(&hasRow, &leftAt)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
				if !hasRow {
					slot, err := assignFreeRoomSlot(ctx, tx, spaceID)
					if err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `INSERT INTO shelf.members
						(space_id, user_id, is_owner, can_add_books, can_edit_books, can_delete_books, can_invite, can_track_progress, room_slot)
						VALUES ($1, $2, false, true, true, true, true, true, $3)`, spaceID, target, slot); err != nil {
						return err
					}
				} else if leftAt != nil {
					slot, err := assignFreeRoomSlot(ctx, tx, spaceID)
					if err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, `UPDATE shelf.members SET left_at = NULL, room_slot = $3, version = version + 1
						WHERE space_id = $1 AND user_id = $2`, spaceID, target, slot); err != nil {
						return err
					}
				}
				// Keep previous owner as full-flag member so both collaborators retain access.
				if _, err := tx.Exec(ctx, `UPDATE shelf.members
					SET is_owner = false, can_add_books = true, can_edit_books = true,
					    can_delete_books = true, can_invite = true, can_track_progress = true, version = version + 1
					WHERE space_id = $1 AND user_id = $2`, spaceID, currentOwner); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE shelf.members
					SET is_owner = true, can_add_books = true, can_edit_books = true,
					    can_delete_books = true, can_invite = true, can_track_progress = true, version = version + 1
					WHERE space_id = $1 AND user_id = $2`, spaceID, target); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, "UPDATE shelf.spaces SET owner_witness = $2 WHERE id = $1", spaceID, target); err != nil {
					return err
				}
				meta["owner_from"] = currentOwner
				meta["owner_to"] = target
				changed = true
			}
		}

		if changed {
			if err := db.BumpRevision(ctx, tx, spaceID); err != nil {
				return err
			}
			if err := recordAudit(ctx, tx, auditEntry{
				ActorID:    actor,
				Action:     "admin.space_updated",
				TargetType: "space",
				TargetID:   strPtr(spaceID.String()),
				Reason:     reason,
				Metadata:   meta,
				IPHash:     hashClientIP(req),
			}); err != nil {
				return err
			}
		}
		detail, err = loadSpaceDetail(ctx, tx, spaceID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	httpx.JSON(w, http.StatusOK, detail)
}

func (r routes) deleteSpace(w http.ResponseWriter, req *http.Request) {
	spaceID, err := httpx.PathUUID(req, "spaceId")
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	values, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, req, httpx.Malformed)
		return
	}
	reason, okReason := cleanOptionalText(values.Get("reason"), maxReasonRunes)
	if !okReason {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	confirm := strings.TrimSpace(values.Get("confirm"))
	actor := auth.Subject(req.Context())

	err = r.database.WithSpaceLock(req.Context(), spaceID, func(ctx context.Context, tx pgx.Tx, _ int64) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		var name string
		var memberCount, bookCount, pdfCount int64
		if err := tx.QueryRow(ctx, `SELECT s.name,
				(SELECT count(*) FROM shelf.members m WHERE m.space_id = s.id AND m.left_at IS NULL),
				(SELECT count(*) FROM shelf.books b WHERE b.space_id = s.id),
				(SELECT count(*) FROM shelf.edition_pdfs ep WHERE ep.space_id = s.id AND ep.retiring_at IS NULL)
			FROM shelf.spaces s WHERE s.id = $1`, spaceID).Scan(&name, &memberCount, &bookCount, &pdfCount); err != nil {
			return err
		}
		if confirm != spaceID.String() {
			return &httpx.Error{
				Status:  http.StatusConflict,
				Code:    "confirmation_required",
				Message: "Type or pass the exact space ID in confirm to permanently delete this space.",
				Details: map[string]any{
					"space_id":     spaceID.String(),
					"space_name":   name,
					"member_count": memberCount,
					"book_count":   bookCount,
					"pdf_count":    pdfCount,
				},
			}
		}

		if _, err := tx.Exec(ctx, `INSERT INTO shelf.cover_attempts
			(subject,space_id,started_at,lease_expires_at,blob_path,public_url,reserved_bytes,billed_ops,state,finished_at)
			SELECT uploader,space_id,created_at,clock_timestamp(),blob_path,public_url,bytes,1,'cleanup_needed',clock_timestamp()
			FROM shelf.covers WHERE space_id=$1
			ON CONFLICT (blob_path) DO UPDATE SET state='cleanup_needed',cover_id=NULL,
			public_url=EXCLUDED.public_url,finished_at=clock_timestamp()`, spaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.cover_attempts SET state='cleanup_needed',cover_id=NULL,
			finished_at=clock_timestamp() WHERE space_id=$1 AND state IN ('pending','committed')`, spaceID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.pdf_upload_attempts SET state='cleanup_needed',
			finished_at=clock_timestamp() WHERE space_id=$1 AND state IN ('pending','committed')`, spaceID); err != nil {
			return err
		}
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
			if _, err := tx.Exec(ctx, statement, spaceID); err != nil {
				return err
			}
		}
		return recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.space_deleted",
			TargetType: "space",
			TargetID:   strPtr(spaceID.String()),
			Reason:     reason,
			Metadata: map[string]any{
				"space_name":   name,
				"member_count": memberCount,
				"book_count":   bookCount,
				"pdf_count":    pdfCount,
			},
			IPHash: hashClientIP(req),
		})
	})
	if err != nil {
		httpx.WriteError(w, req, policy.Missing(err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
