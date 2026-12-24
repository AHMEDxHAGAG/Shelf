CREATE INDEX IF NOT EXISTS books_space_cover ON shelf.books (space_id, cover_id) WHERE cover_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS covers_created_at_id ON shelf.covers (created_at, id);
CREATE INDEX IF NOT EXISTS covers_uploader ON shelf.covers (uploader);

DROP INDEX IF EXISTS shelf.trash_order;
CREATE INDEX trash_order ON shelf.books (space_id, deleted_at DESC, id DESC) WHERE NOT active;

ALTER TABLE shelf.profiles DROP CONSTRAINT IF EXISTS profiles_handle_check;
ALTER TABLE shelf.profiles
  ADD CONSTRAINT profiles_handle_check
  CHECK (handle ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$') NOT VALID;
