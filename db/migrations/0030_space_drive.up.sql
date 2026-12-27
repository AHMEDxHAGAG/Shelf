-- Owner authorization outlives a deleted space only until access revocation finishes.
CREATE TABLE shelf.drive_spaces (
  space_id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  google_id text NOT NULL,
  folder_id text NOT NULL UNIQUE,
  credential bytea NOT NULL,
  suspended boolean NOT NULL DEFAULT false
);

-- One generated Drive ID per attempt, including in-place migrations. Keep the
-- old ETag for rollback. No URLs, access tokens or PDF bytes are stored here.
CREATE TABLE shelf.drive_files (
  attempt_id uuid PRIMARY KEY REFERENCES shelf.pdf_upload_attempts(id) ON DELETE CASCADE,
  file_id text NOT NULL UNIQUE,
  original_etag text,
  verified_at timestamptz
);
-- Per-file grants avoid exposing unverified uploads, unrelated files in the
-- folder, or books a member has never opened. Persist intent before Google I/O.
CREATE TABLE shelf.drive_grants (
  space_id uuid NOT NULL REFERENCES shelf.drive_spaces(space_id),
  file_id text NOT NULL,
  member_id text NOT NULL,
  permission_id text NOT NULL,
  pending_until timestamptz,
  managed boolean NOT NULL DEFAULT false,
  revoke boolean NOT NULL DEFAULT false,
  PRIMARY KEY(file_id,member_id),
  UNIQUE(file_id,permission_id)
);
CREATE INDEX drive_grants_member ON shelf.drive_grants(space_id,member_id);

CREATE FUNCTION shelf.drive_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'members' THEN
    UPDATE shelf.drive_spaces SET suspended=true
      WHERE space_id=OLD.space_id AND owner_id=OLD.user_id;
    IF FOUND THEN
      UPDATE shelf.drive_grants SET revoke=true WHERE space_id=OLD.space_id;
    ELSE
      UPDATE shelf.drive_grants SET revoke=true WHERE space_id=OLD.space_id AND member_id=OLD.user_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'editions' THEN
    UPDATE shelf.drive_grants SET revoke=true WHERE file_id IN (
      SELECT substr(storage_etag,7) FROM shelf.edition_pdfs
      WHERE edition_id=OLD.id AND storage_etag LIKE 'drive:%'
    );
  ELSE
    UPDATE shelf.drive_grants SET revoke=true WHERE file_id=substr(OLD.storage_etag,7)
      AND OLD.storage_etag LIKE 'drive:%';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER drive_book_trash AFTER UPDATE OF book_active ON shelf.editions
  FOR EACH ROW WHEN (NOT NEW.book_active) EXECUTE FUNCTION shelf.drive_revoke();
CREATE TRIGGER drive_member_leave AFTER UPDATE OF left_at,is_owner ON shelf.members
  FOR EACH ROW WHEN (NEW.left_at IS NOT NULL OR (OLD.is_owner AND NOT NEW.is_owner)) EXECUTE FUNCTION shelf.drive_revoke();
CREATE TRIGGER drive_member_delete AFTER DELETE ON shelf.members
  FOR EACH ROW EXECUTE FUNCTION shelf.drive_revoke();
CREATE TRIGGER drive_pdf_retire AFTER UPDATE OF retiring_at OR DELETE ON shelf.edition_pdfs
  FOR EACH ROW EXECUTE FUNCTION shelf.drive_revoke();
