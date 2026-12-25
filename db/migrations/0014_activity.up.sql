CREATE TABLE shelf.activity_events (
  id bigserial PRIMARY KEY,
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  actor_id text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  book_id uuid REFERENCES shelf.books(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'book_added',
    'book_restored',
    'member_joined',
    'book_started',
    'book_finished',
    'chapter_milestone'
  )),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX activity_events_space_id_idx
  ON shelf.activity_events (space_id, id DESC);

CREATE INDEX activity_events_space_book_idx
  ON shelf.activity_events (space_id, book_id);
