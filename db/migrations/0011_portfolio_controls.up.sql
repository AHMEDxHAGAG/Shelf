ALTER TABLE shelf.profiles
  ADD COLUMN portfolio_version bigint NOT NULL DEFAULT 1 CHECK (portfolio_version > 0),
  ADD COLUMN show_currently_reading boolean NOT NULL DEFAULT false,
  ADD COLUMN show_stats boolean NOT NULL DEFAULT true,
  ADD COLUMN show_dates boolean NOT NULL DEFAULT true;

CREATE TABLE shelf.portfolio_space_visibility (
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  hidden boolean NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, space_id)
);

CREATE TABLE shelf.portfolio_book_prefs (
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES shelf.books(id) ON DELETE CASCADE,
  hidden boolean NOT NULL DEFAULT false,
  pinned boolean NOT NULL DEFAULT false,
  pinned_at timestamptz,
  PRIMARY KEY (user_id, book_id)
);

CREATE INDEX portfolio_book_prefs_user_pinned
  ON shelf.portfolio_book_prefs (user_id, pinned_at DESC, book_id)
  WHERE pinned;
