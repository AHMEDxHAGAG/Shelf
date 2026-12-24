-- Private objects only. Cleanup records intentionally outlive books and spaces.
CREATE TABLE shelf.pdf_upload_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  uploaded_by text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 5 AND 52428800),
  original_filename text NOT NULL CHECK (length(original_filename) BETWEEN 1 AND 255),
  legal_attested_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','committed','cleanup_needed','cleaned')),
  finished_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK ((state = 'pending') = (finished_at IS NULL)),
  UNIQUE (
    id, space_id, book_id, edition_id, uploaded_by,
    storage_key, sha256, byte_size, original_filename, legal_attested_at
  )
);
CREATE INDEX pdf_attempts_user ON shelf.pdf_upload_attempts(uploaded_by,created_at);
CREATE INDEX pdf_attempts_space ON shelf.pdf_upload_attempts(space_id,created_at);
CREATE INDEX pdf_attempts_cleanup ON shelf.pdf_upload_attempts(expires_at)
  WHERE state IN ('pending','cleanup_needed');

CREATE TABLE shelf.edition_pdfs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  attempt_id uuid NOT NULL UNIQUE,
  storage_key text NOT NULL UNIQUE,
  storage_etag text NOT NULL CHECK (length(storage_etag) BETWEEN 1 AND 255),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 5 AND 52428800),
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 100000),
  original_filename text NOT NULL CHECK (length(original_filename) BETWEEN 1 AND 255),
  printed_page_offset integer NOT NULL DEFAULT 0,
  uploaded_by text NOT NULL,
  legal_attested_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retiring_at timestamptz,
  FOREIGN KEY (
    attempt_id, space_id, book_id, edition_id, uploaded_by,
    storage_key, sha256, byte_size, original_filename, legal_attested_at
  ) REFERENCES shelf.pdf_upload_attempts(
    id, space_id, book_id, edition_id, uploaded_by,
    storage_key, sha256, byte_size, original_filename, legal_attested_at
  ),
  FOREIGN KEY (space_id,book_id,edition_id) REFERENCES shelf.editions(space_id,book_id,id) ON DELETE CASCADE,
  FOREIGN KEY (space_id,uploaded_by) REFERENCES shelf.members(space_id,user_id)
);
CREATE UNIQUE INDEX edition_pdf_live ON shelf.edition_pdfs(edition_id) WHERE retiring_at IS NULL;
CREATE INDEX edition_pdf_space ON shelf.edition_pdfs(space_id);
CREATE INDEX edition_pdf_retiring ON shelf.edition_pdfs(retiring_at) WHERE retiring_at IS NOT NULL;

-- No storage HTTP calls in transactions. Retirement or physical deletion queues
-- the object in the durable ledger for the future maintenance worker.
CREATE FUNCTION shelf.queue_pdf_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE shelf.pdf_upload_attempts SET state='cleanup_needed', finished_at=now()
      WHERE id=OLD.attempt_id AND state <> 'cleaned';
    RETURN OLD;
  END IF;
  IF NEW.retiring_at IS NOT NULL AND OLD.retiring_at IS NULL THEN
    UPDATE shelf.pdf_upload_attempts SET state='cleanup_needed', finished_at=now()
      WHERE id=NEW.attempt_id AND state <> 'cleaned';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER edition_pdf_cleanup AFTER DELETE OR UPDATE OF retiring_at ON shelf.edition_pdfs
  FOR EACH ROW EXECUTE FUNCTION shelf.queue_pdf_cleanup();
