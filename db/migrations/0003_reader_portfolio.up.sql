SET LOCAL search_path = shelf, pg_catalog;

ALTER TABLE profiles
  ADD COLUMN handle text UNIQUE CHECK (handle ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$'),
  ADD COLUMN bio text CHECK (length(bio) <= 280),
  ADD COLUMN portfolio_public boolean NOT NULL DEFAULT false;

CREATE INDEX profiles_public_handle ON profiles(handle) WHERE portfolio_public AND handle IS NOT NULL;
