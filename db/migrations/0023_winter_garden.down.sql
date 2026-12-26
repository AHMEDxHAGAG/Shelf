UPDATE shelf.members SET room_slot = NULL, version = version + 1 WHERE room_slot >= 28;
ALTER TABLE shelf.members
    DROP CONSTRAINT members_room_slot_range,
    ADD CONSTRAINT members_room_slot_range
        CHECK (room_slot IS NULL OR (room_slot >= 0 AND room_slot < 28));

-- Fill free slots deterministically without moving any seated member. Space-row
-- locking matches membership admission and serializes concurrent departures.
CREATE OR REPLACE FUNCTION shelf.fill_room_slots(target_space uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE assigned integer;
BEGIN
    PERFORM 1 FROM shelf.spaces WHERE id = target_space FOR UPDATE;
    WITH free AS (
        SELECT slot, row_number() OVER (ORDER BY slot) AS n
        FROM generate_series(0, 27) AS slot
        WHERE NOT EXISTS (
            SELECT 1 FROM shelf.members
            WHERE space_id = target_space AND left_at IS NULL AND room_slot = slot
        )
    ), waiting AS (
        SELECT user_id, row_number() OVER (ORDER BY joined_at, user_id) AS n
        FROM shelf.members
        WHERE space_id = target_space AND left_at IS NULL AND room_slot IS NULL
    )
    UPDATE shelf.members m SET room_slot = free.slot, version = m.version + 1
    FROM waiting JOIN free USING (n)
    WHERE m.space_id = target_space AND m.user_id = waiting.user_id;
    GET DIAGNOSTICS assigned = ROW_COUNT;
    RETURN assigned;
END;
$$;

-- Backfill any unassigned active members without disturbing existing seats.
DO $$
DECLARE room record;
BEGIN
    FOR room IN SELECT id FROM shelf.spaces ORDER BY id LOOP
        IF shelf.fill_room_slots(room.id) > 0 THEN
            UPDATE shelf.spaces SET revision = revision + 1 WHERE id = room.id;
        END IF;
    END LOOP;
END;
$$;
