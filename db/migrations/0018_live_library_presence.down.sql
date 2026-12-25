-- 0018_live_library_presence.down.sql

DROP INDEX IF EXISTS shelf.presence_leases_expires;
DROP INDEX IF EXISTS shelf.presence_leases_space_expires;
DROP TABLE IF EXISTS shelf.presence_leases;

DROP INDEX IF EXISTS shelf.members_space_room_slot_active;

ALTER TABLE shelf.members
    DROP CONSTRAINT IF EXISTS members_room_slot_inactive,
    DROP CONSTRAINT IF EXISTS members_room_slot_range,
    DROP COLUMN IF EXISTS room_slot;
