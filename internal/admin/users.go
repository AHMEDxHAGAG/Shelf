package admin

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/auth"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type UserSummary struct {
	ID                string     `json:"id"`
	DisplayName       string     `json:"display_name"`
	Email             *string    `json:"email"`
	Handle            *string    `json:"handle"`
	AvatarURL         *string    `json:"avatar_url"`
	PortfolioPublic   bool       `json:"portfolio_public"`
	CreatedAt         time.Time  `json:"created_at"`
	LastSeenAt        *time.Time `json:"last_seen_at"`
	SyncedAt          time.Time  `json:"synced_at"`
	SuspendedAt       *time.Time `json:"suspended_at"`
	SuspendedReason   *string    `json:"suspended_reason"`
	SuspendedBy       *string    `json:"suspended_by"`
	TokenRevokedAfter *time.Time `json:"token_revoked_after"`
	IsPlatformAdmin   bool       `json:"is_platform_admin"`
	PlatformAdminRole *string    `json:"platform_admin_role"`
	SpaceCount        int64      `json:"space_count"`
	BooksAdded        int64      `json:"books_added"`
	StorageBytes      int64      `json:"storage_bytes"`
	OnlineNow         bool       `json:"online_now"`
}

type UserListResponse struct {
	Items      []UserSummary `json:"items"`
	NextCursor *string       `json:"next_cursor"`
}

type UserSpaceEntry struct {
	SpaceID    uuid.UUID    `json:"space_id"`
	SpaceName  string       `json:"space_name"`
	ArchivedAt *time.Time   `json:"archived_at"`
	IsOwner    bool         `json:"is_owner"`
	Flags      policy.Flags `json:"flags"`
	JoinedAt   time.Time    `json:"joined_at"`
	LeftAt     *time.Time   `json:"left_at"`
	RoomSlot   *int         `json:"room_slot"`
}

type UserActivityEntry struct {
	ID        string     `json:"id"`
	SpaceID   uuid.UUID  `json:"space_id"`
	SpaceName string     `json:"space_name"`
	BookID    *uuid.UUID `json:"book_id"`
	BookTitle *string    `json:"book_title"`
	Kind      string     `json:"kind"`
	CreatedAt time.Time  `json:"created_at"`
}

type UserUploadEntry struct {
	ID               uuid.UUID `json:"id"`
	SpaceID          uuid.UUID `json:"space_id"`
	SpaceName        string    `json:"space_name"`
	BookID           uuid.UUID `json:"book_id"`
	BookTitle        string    `json:"book_title"`
	OriginalFilename string    `json:"original_filename"`
	ByteSize         int64     `json:"byte_size"`
	Backend          string    `json:"backend"`
	CreatedAt        time.Time `json:"created_at"`
}

type UserSessionEntry struct {
	SpaceID   uuid.UUID `json:"space_id"`
	SpaceName string    `json:"space_name"`
	State     string    `json:"state"`
	UpdatedAt time.Time `json:"updated_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

type UserDetailResponse struct {
	User           UserSummary         `json:"user"`
	Spaces         []UserSpaceEntry    `json:"spaces"`
	RecentActivity []UserActivityEntry `json:"recent_activity"`
	RecentUploads  []UserUploadEntry   `json:"recent_uploads"`
	ActiveSessions []UserSessionEntry  `json:"active_sessions"`
}

const userSummarySelect = `SELECT
	p.id, p.display_name, p.email, p.handle, p.avatar_url, p.portfolio_public,
	p.created_at, p.last_seen_at, p.synced_at,
	p.suspended_at, p.suspended_reason, p.suspended_by, p.token_revoked_after,
	(pa.user_id IS NOT NULL) AS is_platform_admin,
	pa.role AS platform_admin_role,
	(SELECT count(*) FROM shelf.members m WHERE m.user_id = p.id AND m.left_at IS NULL) AS space_count,
	(SELECT count(*) FROM shelf.books b WHERE b.created_by = p.id) AS books_added,
	(SELECT coalesce(sum(ep.byte_size), 0) FROM shelf.edition_pdfs ep WHERE ep.uploaded_by = p.id AND ep.retiring_at IS NULL) AS storage_bytes,
	EXISTS (SELECT 1 FROM shelf.presence_leases pl WHERE pl.user_id = p.id AND pl.expires_at > now()) AS online_now
	FROM shelf.profiles p
	LEFT JOIN shelf.platform_admins pa ON pa.user_id = p.id`

func scanUserSummary(row pgx.Row) (UserSummary, error) {
	var u UserSummary
	err := row.Scan(
		&u.ID, &u.DisplayName, &u.Email, &u.Handle, &u.AvatarURL, &u.PortfolioPublic,
		&u.CreatedAt, &u.LastSeenAt, &u.SyncedAt,
		&u.SuspendedAt, &u.SuspendedReason, &u.SuspendedBy, &u.TokenRevokedAfter,
		&u.IsPlatformAdmin, &u.PlatformAdminRole,
		&u.SpaceCount, &u.BooksAdded, &u.StorageBytes, &u.OnlineNow,
	)
	u.CreatedAt = u.CreatedAt.UTC()
	u.SyncedAt = u.SyncedAt.UTC()
	if u.LastSeenAt != nil {
		t := u.LastSeenAt.UTC()
		u.LastSeenAt = &t
	}
	if u.SuspendedAt != nil {
		t := u.SuspendedAt.UTC()
		u.SuspendedAt = &t
	}
	if u.TokenRevokedAfter != nil {
		t := u.TokenRevokedAfter.UTC()
		u.TokenRevokedAfter = &t
	}
	return u, err
}

func (r routes) listUsers(w http.ResponseWriter, req *http.Request) {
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
	case "all", "active", "suspended", "platform_admin":
	default:
		httpx.WriteError(w, req, httpx.Invalid("status"))
		return
	}
	scope := httpx.CursorScope("admin_users", status, strings.ToLower(q))
	limit, after, _, hasCursor, err := httpx.ParsePageQuery(req.URL.RawQuery, 25, 100, scope)
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	var afterAt *time.Time
	var afterID string
	if hasCursor {
		at := after.At
		afterAt = &at
		afterID = after.ID
	}
	var pattern *string
	if q != "" {
		p := likePattern(q)
		pattern = &p
	}

	out := UserListResponse{Items: []UserSummary{}}
	err = r.database.Snapshot(req.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, userSummarySelect+`
			WHERE p.id NOT LIKE 'deleted:%'
			  AND ($1::text IS NULL
			       OR p.display_name ILIKE $1 ESCAPE '\'
			       OR coalesce(p.email, '') ILIKE $1 ESCAPE '\'
			       OR coalesce(p.handle, '') ILIKE $1 ESCAPE '\'
			       OR p.id ILIKE $1 ESCAPE '\')
			  AND ($2 = 'all'
			       OR ($2 = 'active' AND p.suspended_at IS NULL)
			       OR ($2 = 'suspended' AND p.suspended_at IS NOT NULL)
			       OR ($2 = 'platform_admin' AND pa.user_id IS NOT NULL))
			  AND ($3::timestamptz IS NULL OR (p.created_at, p.id) < ($3, $4))
			ORDER BY p.created_at DESC, p.id DESC
			LIMIT $5`, pattern, status, afterAt, afterID, limit+1)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (UserSummary, error) {
			return scanUserSummary(row)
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
				ID:    last.ID,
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

func (r routes) getUser(w http.ResponseWriter, req *http.Request) {
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if !httpx.ValidText(targetID, 256) {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	actor := auth.Subject(req.Context())
	out := UserDetailResponse{
		Spaces:         []UserSpaceEntry{},
		RecentActivity: []UserActivityEntry{},
		RecentUploads:  []UserUploadEntry{},
		ActiveSessions: []UserSessionEntry{},
	}

	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		user, err := scanUserSummary(tx.QueryRow(ctx, userSummarySelect+" WHERE p.id = $1", targetID))
		if err != nil {
			return policy.Missing(err)
		}
		out.User = user

		sRows, err := tx.Query(ctx, `SELECT m.space_id, s.name, s.archived_at, m.is_owner,
				m.can_add_books, m.can_edit_books, m.can_delete_books, m.can_invite, m.can_track_progress,
				m.joined_at, m.left_at, m.room_slot
			FROM shelf.members m
			JOIN shelf.spaces s ON s.id = m.space_id
			WHERE m.user_id = $1
			ORDER BY (m.left_at IS NOT NULL), m.joined_at DESC, m.space_id`, targetID)
		if err != nil {
			return err
		}
		out.Spaces, err = pgx.CollectRows(sRows, func(row pgx.CollectableRow) (UserSpaceEntry, error) {
			var entry UserSpaceEntry
			err := row.Scan(
				&entry.SpaceID, &entry.SpaceName, &entry.ArchivedAt, &entry.IsOwner,
				&entry.Flags.Add, &entry.Flags.Edit, &entry.Flags.Trash, &entry.Flags.Invite, &entry.Flags.Track,
				&entry.JoinedAt, &entry.LeftAt, &entry.RoomSlot,
			)
			entry.JoinedAt = entry.JoinedAt.UTC()
			if entry.ArchivedAt != nil {
				t := entry.ArchivedAt.UTC()
				entry.ArchivedAt = &t
			}
			if entry.LeftAt != nil {
				t := entry.LeftAt.UTC()
				entry.LeftAt = &t
			}
			return entry, err
		})
		if err != nil {
			return err
		}

		aRows, err := tx.Query(ctx, `SELECT e.id::text, e.space_id, s.name, e.book_id, b.title, e.kind, e.created_at
			FROM shelf.activity_events e
			JOIN shelf.spaces s ON s.id = e.space_id
			LEFT JOIN shelf.books b ON (b.space_id, b.id) = (e.space_id, e.book_id)
			WHERE e.actor_id = $1
			ORDER BY e.id DESC
			LIMIT 25`, targetID)
		if err != nil {
			return err
		}
		out.RecentActivity, err = pgx.CollectRows(aRows, func(row pgx.CollectableRow) (UserActivityEntry, error) {
			var entry UserActivityEntry
			err := row.Scan(&entry.ID, &entry.SpaceID, &entry.SpaceName, &entry.BookID, &entry.BookTitle, &entry.Kind, &entry.CreatedAt)
			entry.CreatedAt = entry.CreatedAt.UTC()
			return entry, err
		})
		if err != nil {
			return err
		}

		uRows, err := tx.Query(ctx, `SELECT ep.id, ep.space_id, s.name, ep.book_id, b.title, ep.original_filename,
				ep.byte_size, CASE WHEN ep.storage_etag LIKE 'drive:%' THEN 'drive' ELSE 's3' END, ep.created_at
			FROM shelf.edition_pdfs ep
			JOIN shelf.spaces s ON s.id = ep.space_id
			JOIN shelf.books b ON (b.space_id, b.id) = (ep.space_id, ep.book_id)
			WHERE ep.uploaded_by = $1 AND ep.retiring_at IS NULL
			ORDER BY ep.created_at DESC, ep.id DESC
			LIMIT 20`, targetID)
		if err != nil {
			return err
		}
		out.RecentUploads, err = pgx.CollectRows(uRows, func(row pgx.CollectableRow) (UserUploadEntry, error) {
			var entry UserUploadEntry
			err := row.Scan(&entry.ID, &entry.SpaceID, &entry.SpaceName, &entry.BookID, &entry.BookTitle,
				&entry.OriginalFilename, &entry.ByteSize, &entry.Backend, &entry.CreatedAt)
			entry.CreatedAt = entry.CreatedAt.UTC()
			return entry, err
		})
		if err != nil {
			return err
		}

		lRows, err := tx.Query(ctx, `SELECT pl.space_id, s.name, pl.state, pl.updated_at, pl.expires_at
			FROM shelf.presence_leases pl
			JOIN shelf.spaces s ON s.id = pl.space_id
			WHERE pl.user_id = $1 AND pl.expires_at > now()
			ORDER BY pl.updated_at DESC`, targetID)
		if err != nil {
			return err
		}
		out.ActiveSessions, err = pgx.CollectRows(lRows, func(row pgx.CollectableRow) (UserSessionEntry, error) {
			var entry UserSessionEntry
			err := row.Scan(&entry.SpaceID, &entry.SpaceName, &entry.State, &entry.UpdatedAt, &entry.ExpiresAt)
			entry.UpdatedAt = entry.UpdatedAt.UTC()
			entry.ExpiresAt = entry.ExpiresAt.UTC()
			return entry, err
		})
		if err != nil {
			return err
		}

		return recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.user_inspected",
			TargetType: "user",
			TargetID:   strPtr(targetID),
			IPHash:     hashClientIP(req),
		})
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (r routes) revokeUserSessions(w http.ResponseWriter, req *http.Request) {
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if !httpx.ValidText(targetID, 256) {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	var input struct {
		Reason string `json:"reason"`
	}
	if req.ContentLength != 0 {
		if err := httpx.DecodeJSON(w, req, &input); err != nil {
			httpx.WriteError(w, req, err)
			return
		}
	}
	reason, ok := cleanOptionalText(input.Reason, maxReasonRunes)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	actor := auth.Subject(req.Context())
	var resp struct {
		UserID            string    `json:"user_id"`
		TokenRevokedAfter time.Time `json:"token_revoked_after"`
		LeasesCleared     int64     `json:"leases_cleared"`
	}
	resp.UserID = targetID

	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `UPDATE shelf.profiles
			SET token_revoked_after = clock_timestamp()
			WHERE id = $1
			RETURNING token_revoked_after`, targetID).Scan(&resp.TokenRevokedAfter)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.Unavailable
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE user_id = $1", targetID)
		if err != nil {
			return err
		}
		resp.LeasesCleared = tag.RowsAffected()
		resp.TokenRevokedAfter = resp.TokenRevokedAfter.UTC()
		return recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.user_sessions_revoked",
			TargetType: "user",
			TargetID:   strPtr(targetID),
			Reason:     reason,
			Metadata:   map[string]any{"leases_cleared": resp.LeasesCleared},
			IPHash:     hashClientIP(req),
		})
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (r routes) suspendUser(w http.ResponseWriter, req *http.Request) {
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if !httpx.ValidText(targetID, 256) {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	var input struct {
		Reason string `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	if !httpx.ValidText(input.Reason, maxReasonRunes) {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	reason := strings.TrimSpace(input.Reason)
	actor := auth.Subject(req.Context())
	if targetID == actor {
		httpx.WriteError(w, req, &httpx.Error{
			Status:  http.StatusConflict,
			Code:    "last_admin",
			Message: "You cannot suspend your own administrator account.",
		})
		return
	}

	var updated UserSummary
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		if err := lockPlatformAdmins(ctx, tx); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.profiles WHERE id = $1)", targetID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return httpx.Unavailable
		}
		var isAdmin bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.platform_admins WHERE user_id = $1)", targetID).Scan(&isAdmin); err != nil {
			return err
		}
		if isAdmin {
			var remaining int64
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.platform_admins pa
				JOIN shelf.profiles p ON p.id = pa.user_id
				WHERE pa.user_id <> $1 AND p.suspended_at IS NULL`, targetID).Scan(&remaining); err != nil {
				return err
			}
			if remaining == 0 {
				return errLastAdmin
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE shelf.profiles
			SET suspended_at = clock_timestamp(),
			    suspended_reason = $2,
			    suspended_by = $3,
			    token_revoked_after = clock_timestamp()
			WHERE id = $1`, targetID, reason, actor); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "DELETE FROM shelf.presence_leases WHERE user_id = $1", targetID)
		if err != nil {
			return err
		}
		if err := recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.user_suspended",
			TargetType: "user",
			TargetID:   strPtr(targetID),
			Reason:     reason,
			Metadata:   map[string]any{"leases_cleared": tag.RowsAffected()},
			IPHash:     hashClientIP(req),
		}); err != nil {
			return err
		}
		updated, err = scanUserSummary(tx.QueryRow(ctx, userSummarySelect+" WHERE p.id = $1", targetID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) unsuspendUser(w http.ResponseWriter, req *http.Request) {
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if !httpx.ValidText(targetID, 256) {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	var input struct {
		Reason string `json:"reason"`
	}
	if req.ContentLength != 0 {
		if err := httpx.DecodeJSON(w, req, &input); err != nil {
			httpx.WriteError(w, req, err)
			return
		}
	}
	reason, ok := cleanOptionalText(input.Reason, maxReasonRunes)
	if !ok {
		httpx.WriteError(w, req, httpx.Invalid("reason"))
		return
	}
	actor := auth.Subject(req.Context())
	var updated UserSummary
	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE shelf.profiles
			SET suspended_at = NULL, suspended_reason = NULL, suspended_by = NULL
			WHERE id = $1`, targetID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.Unavailable
		}
		if err := recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     "admin.user_unsuspended",
			TargetType: "user",
			TargetID:   strPtr(targetID),
			Reason:     reason,
			IPHash:     hashClientIP(req),
		}); err != nil {
			return err
		}
		updated, err = scanUserSummary(tx.QueryRow(ctx, userSummarySelect+" WHERE p.id = $1", targetID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}

func (r routes) setPlatformAdmin(w http.ResponseWriter, req *http.Request) {
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if !httpx.ValidText(targetID, 256) {
		httpx.WriteError(w, req, httpx.Invalid("userId"))
		return
	}
	var input struct {
		Enabled *bool  `json:"enabled"`
		Note    string `json:"note"`
		Reason  string `json:"reason"`
	}
	if err := httpx.DecodeJSON(w, req, &input); err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	note, okNote := cleanOptionalText(input.Note, maxNoteRunes)
	reason, okReason := cleanOptionalText(input.Reason, maxReasonRunes)
	if input.Enabled == nil || !okNote || !okReason {
		httpx.WriteError(w, req, httpx.Invalid("enabled", "note", "reason"))
		return
	}
	actor := auth.Subject(req.Context())
	var updated UserSummary

	err := r.database.Transaction(req.Context(), pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := requireAdminInTx(ctx, tx, actor); err != nil {
			return err
		}
		if err := lockPlatformAdmins(ctx, tx); err != nil {
			return err
		}
		var suspendedAt *time.Time
		if err := tx.QueryRow(ctx, "SELECT suspended_at FROM shelf.profiles WHERE id = $1", targetID).Scan(&suspendedAt); err != nil {
			return policy.Missing(err)
		}
		var action string
		if *input.Enabled {
			if suspendedAt != nil {
				return errAccountSuspended
			}
			if _, err := tx.Exec(ctx, `INSERT INTO shelf.platform_admins (user_id, role, granted_by, note)
				VALUES ($1, 'super_admin', $2, $3)
				ON CONFLICT (user_id) DO UPDATE SET note = CASE WHEN $3 <> '' THEN $3 ELSE shelf.platform_admins.note END`,
				targetID, actor, note); err != nil {
				return err
			}
			action = "admin.platform_admin_granted"
		} else {
			var remaining int64
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.platform_admins pa
				JOIN shelf.profiles p ON p.id = pa.user_id
				WHERE pa.user_id <> $1 AND p.suspended_at IS NULL`, targetID).Scan(&remaining); err != nil {
				return err
			}
			if remaining == 0 {
				return errLastAdmin
			}
			if _, err := tx.Exec(ctx, "DELETE FROM shelf.platform_admins WHERE user_id = $1", targetID); err != nil {
				return err
			}
			action = "admin.platform_admin_revoked"
		}
		if err := recordAudit(ctx, tx, auditEntry{
			ActorID:    actor,
			Action:     action,
			TargetType: "user",
			TargetID:   strPtr(targetID),
			Reason:     reason,
			Metadata:   map[string]any{"enabled": *input.Enabled, "note": note},
			IPHash:     hashClientIP(req),
		}); err != nil {
			return err
		}
		var err error
		updated, err = scanUserSummary(tx.QueryRow(ctx, userSummarySelect+" WHERE p.id = $1", targetID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, req, err)
		return
	}
	httpx.JSON(w, http.StatusOK, updated)
}
