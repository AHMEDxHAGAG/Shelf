package admin

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/AHMEDxHAGAG/Shelf/internal/db"
	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/jackc/pgx/v5"
)

const BootstrapEnvVar = "PLATFORM_ADMIN_BOOTSTRAP_IDS"

type BootstrapResult struct {
	Granted  []string `json:"granted"`
	Existing []string `json:"existing"`
	Missing  []string `json:"missing"`
}

type AdminRecord struct {
	UserID      string    `json:"user_id"`
	DisplayName string    `json:"display_name"`
	Email       *string   `json:"email"`
	Role        string    `json:"role"`
	GrantedBy   *string   `json:"granted_by"`
	GrantedAt   time.Time `json:"granted_at"`
	Note        string    `json:"note"`
}

// ParseBootstrapIDs splits comma- or whitespace-separated user IDs, removes
// duplicates, and drops empty entries.
func ParseBootstrapIDs(raw string) []string {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t' || r == '\n' || r == '\r'
	})
	seen := make(map[string]struct{}, len(parts))
	ids := make([]string, 0, len(parts))
	for _, part := range parts {
		id := strings.TrimSpace(part)
		if id == "" || !httpx.ValidText(id, 256) {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	return ids
}

// Bootstrap idempotently grants super_admin to existing verified profiles.
// Missing profile IDs are reported without fabricating profile rows.
func Bootstrap(ctx context.Context, database *db.DB, userIDs []string, note string, dryRun bool) (BootstrapResult, error) {
	result := BootstrapResult{
		Granted:  []string{},
		Existing: []string{},
		Missing:  []string{},
	}
	cleanedNote, ok := cleanOptionalText(note, maxNoteRunes)
	if !ok {
		return result, errors.New("note exceeds maximum length or contains invalid characters")
	}
	if cleanedNote == "" {
		cleanedNote = "Bootstrap super_admin"
	}
	if len(userIDs) == 0 {
		return result, nil
	}

	err := database.Transaction(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(ctx context.Context, tx pgx.Tx) error {
		if err := lockPlatformAdmins(ctx, tx); err != nil {
			return err
		}
		for _, id := range userIDs {
			var profileExists bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.profiles WHERE id = $1)", id).Scan(&profileExists); err != nil {
				return err
			}
			if !profileExists {
				result.Missing = append(result.Missing, id)
				continue
			}
			var already bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM shelf.platform_admins WHERE user_id = $1)", id).Scan(&already); err != nil {
				return err
			}
			if already {
				result.Existing = append(result.Existing, id)
				continue
			}
			if !dryRun {
				tag, err := tx.Exec(ctx, `INSERT INTO shelf.platform_admins (user_id, role, granted_by, note)
					VALUES ($1, 'super_admin', NULL, $2) ON CONFLICT (user_id) DO NOTHING`, id, cleanedNote)
				if err != nil {
					return err
				}
				if tag.RowsAffected() == 1 {
					target := id
					if err := recordAudit(ctx, tx, auditEntry{
						ActorID:    id,
						Action:     "admin.bootstrap_granted",
						TargetType: "user",
						TargetID:   &target,
						Reason:     cleanedNote,
						Metadata:   map[string]any{"source": "bootstrap"},
					}); err != nil {
						return err
					}
					result.Granted = append(result.Granted, id)
					continue
				}
				result.Existing = append(result.Existing, id)
				continue
			}
			result.Granted = append(result.Granted, id)
		}
		return nil
	})
	return result, err
}

// ListAdmins returns all currently registered platform admins.
func ListAdmins(ctx context.Context, database *db.DB) ([]AdminRecord, error) {
	rows, err := database.Query(ctx, `SELECT pa.user_id, p.display_name, p.email, pa.role, pa.granted_by, pa.granted_at, pa.note
		FROM shelf.platform_admins pa
		JOIN shelf.profiles p ON p.id = pa.user_id
		ORDER BY pa.granted_at ASC, pa.user_id ASC`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (AdminRecord, error) {
		var rec AdminRecord
		err := row.Scan(&rec.UserID, &rec.DisplayName, &rec.Email, &rec.Role, &rec.GrantedBy, &rec.GrantedAt, &rec.Note)
		rec.GrantedAt = rec.GrantedAt.UTC()
		return rec, err
	})
}
