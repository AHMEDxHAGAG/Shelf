DROP INDEX IF EXISTS shelf.profiles_public_handle;

ALTER TABLE shelf.profiles
  DROP COLUMN IF EXISTS portfolio_public,
  DROP COLUMN IF EXISTS bio,
  DROP COLUMN IF EXISTS handle;
