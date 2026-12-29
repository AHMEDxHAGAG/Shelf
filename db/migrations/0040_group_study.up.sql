-- A room has a single clock. Starting the next cycle replaces only the clock,
-- never another member's session or their private study history.
CREATE TABLE shelf.room_sprints (
  space_id uuid PRIMARY KEY REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  focus_until timestamptz NOT NULL,
  break_until timestamptz NOT NULL CHECK (break_until > focus_until)
);

ALTER TABLE shelf.study_sessions ADD COLUMN sprint_id uuid, ADD COLUMN sprint_ends_at timestamptz,
  ADD CONSTRAINT study_sprint_clock CHECK (
    (sprint_id IS NULL) = (sprint_ends_at IS NULL)
    AND (sprint_id IS NULL OR status <> 'paused')
  );

-- Expose expired sprints immediately, including when every tab is closed.
-- Their running row is settled lazily before starting another timer.
CREATE VIEW shelf.completed_study AS
  SELECT id, user_id, space_id, book_id, label, accumulated_seconds, created_at, updated_at
    FROM shelf.study_sessions WHERE status = 'completed'
  UNION ALL
  SELECT id, user_id, space_id, book_id, label,
         greatest(0, floor(extract(epoch FROM sprint_ends_at - last_resumed_at)))::bigint,
         created_at, sprint_ends_at
    FROM shelf.study_sessions WHERE status = 'running' AND sprint_ends_at <= now();

CREATE TABLE shelf.club_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES shelf.books(id) ON DELETE CASCADE,
  chapter text NOT NULL CHECK (char_length(chapter) BETWEEN 1 AND 120),
  agenda text NOT NULL CHECK (char_length(agenda) <= 500),
  starts_at timestamptz NOT NULL,
  weekly boolean NOT NULL DEFAULT false
);
CREATE INDEX club_space_time ON shelf.club_sessions (space_id, starts_at);

CREATE TABLE shelf.club_rsvps (
  session_id uuid NOT NULL REFERENCES shelf.club_sessions(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  PRIMARY KEY (session_id, user_id)
);
