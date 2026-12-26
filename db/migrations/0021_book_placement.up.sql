ALTER TABLE shelf.books
  ADD COLUMN shelf_bay_id text,
  ADD COLUMN shelf_row_id text,
  ADD CONSTRAINT books_placement_check CHECK (
    (shelf_bay_id IS NULL AND shelf_row_id IS NULL) OR
    (shelf_bay_id IS NOT NULL AND shelf_bay_id ~ '^((rear|upper_r1)_bay_[1-8]|west_bay_[1-4])$'
      AND (shelf_row_id IS NULL OR shelf_row_id ~ ('^' || shelf_bay_id || '_r[0-4]$')))
  );
