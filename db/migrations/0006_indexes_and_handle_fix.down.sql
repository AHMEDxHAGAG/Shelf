ALTER TABLE shelf.profiles DROP CONSTRAINT IF EXISTS profiles_handle_check;
ALTER TABLE shelf.profiles
  ADD CONSTRAINT profiles_handle_check
  CHECK (handle ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$');

DROP INDEX IF EXISTS shelf.trash_order;
CREATE INDEX trash_order ON shelf.books (space_id, deleted_at DESC) WHERE NOT active;

DROP INDEX IF EXISTS shelf.covers_uploader;
DROP INDEX IF EXISTS shelf.covers_created_at_id;
DROP INDEX IF EXISTS shelf.books_space_cover;
