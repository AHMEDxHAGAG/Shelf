-- 0018_live_library_presence.up.sql
-- Adds deterministic member room slots (0..19) for the 20-member capacity invariant
-- and temporary tab-scoped presence leases for Shelf's live 3D library.

ALTER TABLE shelf.members
    ADD COLUMN room_slot smallint;

ALTER TABLE shelf.members
    ADD CONSTRAINT members_room_slot_range
        CHECK (room_slot IS NULL OR (room_slot >= 0 AND room_slot < 20)),
    ADD CONSTRAINT members_room_slot_inactive
        CHECK (left_at IS NULL OR room_slot IS NULL);

CREATE UNIQUE INDEX members_space_room_slot_active
    ON shelf.members (space_id, room_slot)
    WHERE left_at IS NULL AND room_slot IS NOT NULL;

-- Backfill existing active members deterministically (owners first, then joined_at, user_id).
-- Legacy spaces with more than 20 active members keep all existing memberships intact:
-- the first 20 receive slots 0..19 and overflow members remain room_slot = NULL
-- until the space drops below capacity.
WITH ranked AS (
    SELECT
        space_id,
        user_id,
        ROW_NUMBER() OVER (
            PARTITION BY space_id
            ORDER BY is_owner DESC, joined_at ASC, user_id ASC
        ) - 1 AS slot_num
    FROM shelf.members
    WHERE left_at IS NULL
)
UPDATE shelf.members AS m
SET room_slot = r.slot_num
FROM ranked AS r
WHERE m.space_id = r.space_id
  AND m.user_id = r.user_id
  AND r.slot_num < 20;

CREATE TABLE shelf.presence_leases (
    space_id uuid NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL
        CHECK (char_length(session_id) BETWEEN 16 AND 64 AND session_id ~ '^[A-Za-z0-9_-]+$'),
    membership_joined_at timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('browsing', 'reading')),
    seq bigint NOT NULL CHECK (seq >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (space_id, user_id, session_id),
    FOREIGN KEY (space_id, user_id)
        REFERENCES shelf.members (space_id, user_id)
        ON DELETE CASCADE
);

CREATE INDEX presence_leases_space_expires
    ON shelf.presence_leases (space_id, expires_at);

CREATE INDEX presence_leases_expires
    ON shelf.presence_leases (expires_at);
