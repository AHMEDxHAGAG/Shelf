-- Fill free slots deterministically without moving any seated member. Space-row
-- locking matches membership admission and serializes concurrent departures.
CREATE FUNCTION shelf.fill_room_slots(target_space uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE assigned integer;
BEGIN
    PERFORM 1 FROM shelf.spaces WHERE id = target_space FOR UPDATE;
    WITH free AS (
        SELECT slot, row_number() OVER (ORDER BY slot) AS n
        FROM generate_series(0, 19) AS slot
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

-- Repair already-deployed legacy overflow rooms, including rooms now below 20.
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

CREATE FUNCTION shelf.reassign_departed_room_slot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM shelf.fill_room_slots(OLD.space_id);
    RETURN NULL;
END;
$$;

-- Covers leave, owner removal, transfer-and-leave, and account deletion.
CREATE TRIGGER reassign_room_slot_update
AFTER UPDATE OF room_slot, left_at ON shelf.members
FOR EACH ROW WHEN (OLD.left_at IS NULL AND NEW.left_at IS NOT NULL)
EXECUTE FUNCTION shelf.reassign_departed_room_slot();

CREATE TRIGGER reassign_room_slot_delete
AFTER DELETE ON shelf.members
FOR EACH ROW WHEN (OLD.left_at IS NULL AND OLD.room_slot IS NOT NULL)
EXECUTE FUNCTION shelf.reassign_departed_room_slot();
