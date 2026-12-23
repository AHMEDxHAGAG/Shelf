CREATE TABLE shelf.cover_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL,
  space_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz NOT NULL,
  blob_path text UNIQUE,
  public_url text,
  reserved_bytes integer NOT NULL,
  billed_ops integer NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('pending','committed','failed','cleanup_needed','cleaned')),
  cover_id uuid REFERENCES shelf.covers(id) ON DELETE SET NULL,
  finished_at timestamptz
);

CREATE INDEX cover_attempts_subject_started ON shelf.cover_attempts(subject, started_at);
CREATE INDEX cover_attempts_started ON shelf.cover_attempts(started_at);
CREATE INDEX cover_attempts_cleanup ON shelf.cover_attempts(lease_expires_at)
  WHERE state IN ('pending','cleanup_needed');
