package spaces

import (
	"context"
	"errors"

	"github.com/AHMEDxHAGAG/Shelf/internal/httpx"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var spaceFull = &httpx.Error{Status: 409, Code: "space_full", Message: "This space is full. A spot opens when someone leaves."}

// Admit inserts a reader under the same space lock for invites and public joins.
func Admit(ctx context.Context, tx pgx.Tx, id uuid.UUID, sub string) error {
	var activeCount int
	var expanded, banned bool
	if err := tx.QueryRow(ctx, `SELECT community IS NOT NULL, EXISTS(SELECT FROM shelf.members WHERE space_id=$1 AND user_id=$2 AND banned) FROM shelf.spaces WHERE id=$1`, id, sub).Scan(&expanded, &banned); err != nil {
		return err
	}
	if banned {
		return httpx.Forbidden
	}
	limit := MaxSpaceMembers
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM shelf.members
				WHERE space_id=$1 AND left_at IS NULL`, id).Scan(&activeCount); err != nil {
		return err
	}
	if activeCount >= limit {
		return spaceFull
	}
	var slot *int
	if !expanded {
		if err := tx.QueryRow(ctx, `SELECT s.slot
				FROM generate_series(0, $2 - 1) AS s(slot)
				WHERE NOT EXISTS (
					SELECT 1 FROM shelf.members m
					WHERE m.space_id=$1 AND m.left_at IS NULL AND m.room_slot=s.slot
				)
				ORDER BY s.slot
				LIMIT 1`, id, RoomCapacity).Scan(&slot); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	// A bearer subject may accept before syncing their display profile.
	// Profile sync replaces this default without affecting membership.
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.profiles (id,display_name)
				VALUES ($1,'Shelf reader') ON CONFLICT (id) DO NOTHING`, sub); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO shelf.members (space_id,user_id,can_track_progress,room_slot)
				VALUES ($1,$2,true,$3) ON CONFLICT (space_id,user_id) DO UPDATE SET left_at=NULL, permissions=NULL, joined_at=now(),
				room_slot=$3, is_owner=false, can_add_books=false, can_edit_books=false, can_delete_books=false,
				can_invite=false, can_track_progress=true, version=shelf.members.version+1`, id, sub, slot); err != nil {
		return err
	}
	return nil
}
