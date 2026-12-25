CREATE TABLE shelf.reading_goals (
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  year integer NOT NULL CHECK (year BETWEEN 1900 AND 2100),
  target_books integer NOT NULL CHECK (target_books BETWEEN 1 AND 1000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, year)
);

CREATE TABLE shelf.reading_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  started_at date,
  finished_at date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (space_id, book_id) REFERENCES shelf.books(space_id, id) ON DELETE CASCADE,
  CHECK (started_at IS NULL OR finished_at IS NULL OR finished_at >= started_at)
);

CREATE INDEX reading_runs_user_book_idx
  ON shelf.reading_runs (user_id, space_id, book_id, finished_at DESC NULLS FIRST, created_at DESC);
