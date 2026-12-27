ALTER TABLE shelf.room_radio DROP CONSTRAINT IF EXISTS room_radio_station_check;
ALTER TABLE shelf.room_radio
    ADD CONSTRAINT room_radio_station_check
    CHECK (station IN ('quiet', 'lofi', 'xsong', 'off'));
