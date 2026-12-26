DROP TRIGGER IF EXISTS reassign_room_slot_delete ON shelf.members;
DROP TRIGGER IF EXISTS reassign_room_slot_update ON shelf.members;
DROP FUNCTION IF EXISTS shelf.reassign_departed_room_slot();
DROP FUNCTION IF EXISTS shelf.fill_room_slots(uuid);
