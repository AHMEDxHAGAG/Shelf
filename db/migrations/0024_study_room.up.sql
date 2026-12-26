ALTER TABLE shelf.books ADD COLUMN book_size text
    CHECK (book_size IN ('pocket','standard','large','landscape'));
ALTER TABLE shelf.presence_leases ADD COLUMN connections jsonb;
CREATE TABLE shelf.room_radio (
    space_id uuid PRIMARY KEY REFERENCES shelf.spaces(id) ON DELETE CASCADE,
    station text NOT NULL CHECK (station IN ('quiet','lofi','off')),
    tuned_at timestamptz NOT NULL DEFAULT now()
);
