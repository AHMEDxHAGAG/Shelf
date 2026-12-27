ALTER TABLE shelf.books
  ADD COLUMN shelf_section integer,
  ADD COLUMN shelf_position smallint,
  ADD CONSTRAINT books_order_check CHECK (
    (shelf_section IS NULL AND shelf_position IS NULL) OR
    (shelf_row_id IS NOT NULL AND shelf_section IS NOT NULL AND shelf_section >= 0
      AND shelf_position IS NOT NULL AND shelf_position BETWEEN 0 AND 17)
  );
