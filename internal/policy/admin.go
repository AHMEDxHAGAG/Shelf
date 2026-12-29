package policy

import (
	"context"
	"errors"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/jackc/pgx/v5"
)

type PlatformAdmin struct {
	UserID    string    `json:"user_id"`
	Role      string    `json:"role"`
	GrantedBy *string   `json:"granted_by"`
	GrantedAt time.Time `json:"granted_at"`
	Note      string    `json:"note"`
}

type platformAdminContextKey struct{}

// WithPlatformAdmin stores an already verified active platform admin in ctx.
func WithPlatformAdmin(ctx context.Context, admin PlatformAdmin) context.Context {
	return context.WithValue(ctx, platformAdminContextKey{}, admin)
}

// PlatformAdminFromContext retrieves the verified platform admin from ctx.
func PlatformAdminFromContext(ctx context.Context) (PlatformAdmin, bool) {
	admin, ok := ctx.Value(platformAdminContextKey{}).(PlatformAdmin)
	return admin, ok
}

// RequirePlatformAdmin verifies that sub is an unsuspended platform super-admin.
// Missing/empty subject returns 401; non-admin or suspended admin returns 403.
func RequirePlatformAdmin(ctx context.Context, q db.Queryer, sub string) (PlatformAdmin, error) {
	if sub == "" {
		return PlatformAdmin{}, httpx.Unauthenticated
	}
	var admin PlatformAdmin
	err := q.QueryRow(ctx, `SELECT pa.user_id, pa.role, pa.granted_by, pa.granted_at, pa.note
		FROM shelf.platform_admins pa
		JOIN shelf.profiles p ON p.id = pa.user_id
		WHERE pa.user_id = $1 AND p.suspended_at IS NULL`, sub).
		Scan(&admin.UserID, &admin.Role, &admin.GrantedBy, &admin.GrantedAt, &admin.Note)
	if errors.Is(err, pgx.ErrNoRows) {
		return PlatformAdmin{}, httpx.Forbidden
	}
	if err != nil {
		return PlatformAdmin{}, err
	}
	admin.GrantedAt = admin.GrantedAt.UTC()
	return admin, nil
}
