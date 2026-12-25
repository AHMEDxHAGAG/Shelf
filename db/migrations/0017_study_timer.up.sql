ALTER TABLE shelf.profiles
  ADD COLUMN share_study_time boolean NOT NULL DEFAULT false;

CREATE TABLE shelf.study_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  space_id uuid REFERENCES shelf.spaces(id) ON DELETE SET NULL,
  book_id uuid REFERENCES shelf.books(id) ON DELETE SET NULL,
  label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 120),
  status text NOT NULL CHECK (status IN ('running', 'paused', 'completed')),
  accumulated_seconds bigint NOT NULL DEFAULT 0 CHECK (accumulated_seconds >= 0),
  last_resumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'running') = (last_resumed_at IS NOT NULL))
);

CREATE UNIQUE INDEX study_sessions_one_active_per_user
  ON shelf.study_sessions (user_id)
  WHERE status IN ('running', 'paused');

CREATE INDEX study_sessions_user_history_idx
  ON shelf.study_sessions (user_id, updated_at DESC);

CREATE INDEX study_sessions_completed_user_idx
  ON shelf.study_sessions (user_id, updated_at)
  WHERE status = 'completed';

CREATE INDEX study_sessions_space_completed_idx
  ON shelf.study_sessions (space_id, user_id, updated_at)
  WHERE status = 'completed' AND space_id IS NOT NULL;
