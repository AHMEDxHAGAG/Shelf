-- Existing spaces remain invite-only. Once converted, a space keeps dynamic
-- occupancy even when unlisted, so existing memberships are never evicted.
ALTER TABLE shelf.spaces ADD COLUMN community jsonb;
CREATE UNIQUE INDEX community_slug ON shelf.spaces ((community->>'slug')) WHERE community IS NOT NULL;
CREATE INDEX public_directory ON shelf.spaces(created_at DESC) WHERE community->>'public'='true';
ALTER TABLE shelf.members ADD COLUMN permissions jsonb, ADD COLUMN banned boolean NOT NULL DEFAULT false;
ALTER TABLE shelf.presence_leases ADD COLUMN live_slot smallint CHECK (live_slot BETWEEN 0 AND 35);
ALTER TABLE shelf.books ADD COLUMN open_id text;
CREATE UNIQUE INDEX active_open_edition ON shelf.books(space_id,open_id) WHERE active AND open_id IS NOT NULL;
CREATE TABLE shelf.community_reports (
 space_id uuid NOT NULL REFERENCES shelf.spaces ON DELETE CASCADE,
 reporter text NOT NULL REFERENCES shelf.profiles ON DELETE CASCADE,
 target text NOT NULL DEFAULT '',
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(space_id,reporter,target)
);
