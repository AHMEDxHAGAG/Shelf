package admin

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/AHMEDxHAGAG/Shelf/internal/policy"
	"github.com/jackc/pgx/v5"
)

const (
	// Advisory lock serializing platform_admins grants/revocations and last-admin checks.
	platformAdminLockNamespace int32 = 7368656
	platformAdminLockKey       int32 = 3

	maxReasonRunes = 1000
	maxNoteRunes   = 500
	maxBannerRunes = 500
	maxSearchRunes = 200
)

var (
	errLastAdmin = &httpx.Error{
		Status:  http.StatusConflict,
		Code:    "last_admin",
		Message: "At least one active platform super-admin must remain.",
	}
	errAccountSuspended = &httpx.Error{
		Status:  http.StatusConflict,
		Code:    "account_suspended",
		Message: "This account is suspended.",
	}
)

// Deps supplies optional object-storage cleanup hooks to the admin console.
type Deps struct {
	DeletePDF   func(context.Context, string) error
	DeleteCover func(context.Context, string) error
}

type routes struct {
	database *db.DB
	deps     Deps
}

func Register(mux policy.Registrar, database *db.DB, deps Deps) {
	r := routes{database: database, deps: deps}
	mux.HandleFunc("GET /api/v1/admin/stats", r.getStats)
	mux.HandleFunc("GET /api/v1/admin/users", r.listUsers)
	mux.HandleFunc("GET /api/v1/admin/users/{userId}", r.getUser)
	mux.HandleFunc("POST /api/v1/admin/users/{userId}/revoke-sessions", r.revokeUserSessions)
	mux.HandleFunc("POST /api/v1/admin/users/{userId}/suspend", r.suspendUser)
	mux.HandleFunc("POST /api/v1/admin/users/{userId}/unsuspend", r.unsuspendUser)
	mux.HandleFunc("PUT /api/v1/admin/users/{userId}/platform-admin", r.setPlatformAdmin)
	mux.HandleFunc("GET /api/v1/admin/spaces", r.listSpaces)
	mux.HandleFunc("GET /api/v1/admin/spaces/{spaceId}", r.getSpace)
	mux.HandleFunc("PATCH /api/v1/admin/spaces/{spaceId}", r.updateSpace)
	mux.HandleFunc("DELETE /api/v1/admin/spaces/{spaceId}", r.deleteSpace)
	mux.HandleFunc("GET /api/v1/admin/books", r.listBooks)
	mux.HandleFunc("DELETE /api/v1/admin/books/{bookId}", r.deleteBook)
	mux.HandleFunc("GET /api/v1/admin/storage/orphans", r.storageOrphans)
	mux.HandleFunc("POST /api/v1/admin/storage/cleanup", r.storageCleanup)
	mux.HandleFunc("GET /api/v1/admin/toc/summary", r.tocSummary)
	mux.HandleFunc("GET /api/v1/admin/audit-log", r.listAuditLog)
	mux.HandleFunc("GET /api/v1/admin/settings", r.getSettings)
	mux.HandleFunc("PATCH /api/v1/admin/settings", r.updateSettings)
}

type auditEntry struct {
	ActorID    string
	Action     string
	TargetType string
	TargetID   *string
	Reason     string
	Metadata   map[string]any
	IPHash     *string
}

func recordAudit(ctx context.Context, q db.Queryer, entry auditEntry) error {
	meta := []byte("{}")
	if len(entry.Metadata) > 0 {
		encoded, err := json.Marshal(entry.Metadata)
		if err != nil {
			return err
		}
		meta = encoded
	}
	_, err := q.Exec(ctx, `INSERT INTO shelf.admin_audit_log
		(actor_id, action, target_type, target_id, reason, metadata, ip_hash)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
		entry.ActorID, entry.Action, entry.TargetType, entry.TargetID, entry.Reason, string(meta), entry.IPHash)
	return err
}

func hashClientIP(r *http.Request) *string {
	ip := strings.TrimSpace(httpx.ClientIP(r))
	if ip == "" || ip == "unknown" {
		return nil
	}
	sum := sha256.Sum256([]byte("shelf-admin-ip:" + ip))
	encoded := hex.EncodeToString(sum[:16])
	return &encoded
}

func strPtr(s string) *string {
	return &s
}

func lockPlatformAdmins(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, "SELECT pg_catalog.pg_advisory_xact_lock($1, $2)", platformAdminLockNamespace, platformAdminLockKey)
	return err
}

func cleanOptionalText(raw string, maxRunes int) (string, bool) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
		return "", false
	}
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxRunes {
		return "", false
	}
	return trimmed, true
}

func cleanSearchQuery(raw string) (string, bool) {
	cleaned, ok := cleanOptionalText(raw, maxSearchRunes)
	return cleaned, ok
}

func likePattern(q string) string {
	escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q)
	return "%" + escaped + "%"
}

func requireAdminInTx(ctx context.Context, tx pgx.Tx, sub string) (policy.PlatformAdmin, error) {
	return policy.RequirePlatformAdmin(ctx, tx, sub)
}
