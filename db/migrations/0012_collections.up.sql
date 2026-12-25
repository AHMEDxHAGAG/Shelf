ALTER TABLE shelf.books
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN series_name text CHECK (series_name IS NULL OR length(trim(series_name)) BETWEEN 1 AND 200),
  ADD COLUMN series_number numeric(6,2) CHECK (series_number IS NULL OR series_number > 0);

CREATE INDEX books_tags_gin ON shelf.books USING gin (tags) WHERE active;
CREATE INDEX books_series_order ON shelf.books (space_id, lower(series_name), series_number, id)
  WHERE active AND series_name IS NOT NULL;

CREATE TABLE shelf.collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  description text CHECK (description IS NULL OR length(description) <= 1000),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (space_id, id)
);

CREATE UNIQUE INDEX collections_space_lower_name
  ON shelf.collections (space_id, lower(trim(name)));
CREATE INDEX collections_space_order
  ON shelf.collections (space_id, position, created_at, id);

CREATE TABLE shelf.collection_books (
  collection_id uuid NOT NULL REFERENCES shelf.collections(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES shelf.books(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection_id, book_id)
);

CREATE INDEX collection_books_book_id ON shelf.collection_books (book_id, collection_id);
