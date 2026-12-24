CREATE SCHEMA shelf;
SET LOCAL search_path = shelf, pg_catalog;

CREATE TABLE profiles (
  id text PRIMARY KEY,
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  avatar_url text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  owner_witness text NOT NULL,
  witness_flag boolean GENERATED ALWAYS AS (true) STORED,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE members (
  space_id uuid NOT NULL REFERENCES spaces(id),
  user_id text NOT NULL REFERENCES profiles(id),
  is_owner boolean NOT NULL DEFAULT false,
  can_add_books boolean NOT NULL DEFAULT false,
  can_edit_books boolean NOT NULL DEFAULT false,
  can_delete_books boolean NOT NULL DEFAULT false,
  can_invite boolean NOT NULL DEFAULT false,
  can_track_progress boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (space_id,user_id),
  UNIQUE (space_id,user_id,is_owner),
  CHECK (NOT is_owner OR (left_at IS NULL AND can_add_books AND can_edit_books
    AND can_delete_books AND can_invite AND can_track_progress))
);
ALTER TABLE spaces ADD CONSTRAINT active_owner
  FOREIGN KEY (id,owner_witness,witness_flag)
  REFERENCES members(space_id,user_id,is_owner) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX my_spaces ON members(user_id,space_id) WHERE left_at IS NULL;

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id),
  creator text NOT NULL,
  token_hash bytea UNIQUE NOT NULL CHECK (octet_length(token_hash)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  max_uses integer NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  uses integer NOT NULL DEFAULT 0 CHECK (uses BETWEEN 0 AND max_uses),
  FOREIGN KEY (space_id,creator) REFERENCES members(space_id,user_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '720 hours')
);
CREATE INDEX invite_list ON invites(space_id,created_at DESC);

CREATE TABLE covers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  uploader text NOT NULL,
  blob_path text UNIQUE NOT NULL,
  public_url text UNIQUE NOT NULL,
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/webp')),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 499999),
  created_at timestamptz NOT NULL DEFAULT now(),
  retiring_at timestamptz,
  UNIQUE (space_id,id),
  FOREIGN KEY (space_id,uploader) REFERENCES members(space_id,user_id)
);
CREATE TABLE books (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  author text NOT NULL CHECK (length(trim(author)) BETWEEN 1 AND 300),
  norm_title text COLLATE "C" NOT NULL CHECK (length(norm_title) BETWEEN 1 AND 300),
  norm_author text COLLATE "C" NOT NULL CHECK (length(norm_author) BETWEEN 1 AND 300),
  distinct_slot uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  ol_work_id text CHECK (ol_work_id ~ '^OL[0-9]+W$'),
  description text CHECK (length(description)<=10000),
  cover_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  deleted_by text,
  active boolean GENERATED ALWAYS AS (deleted_at IS NULL) STORED,
  UNIQUE (space_id,id),
  UNIQUE (space_id,id,active),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  CHECK (distinct_slot='00000000-0000-0000-0000-000000000000' OR distinct_slot=id),
  FOREIGN KEY (space_id,created_by) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,deleted_by) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,cover_id) REFERENCES covers(space_id,id)
);
CREATE UNIQUE INDEX live_work ON books(space_id,ol_work_id)
  WHERE active AND ol_work_id IS NOT NULL;
CREATE UNIQUE INDEX live_name ON books(space_id,norm_title,norm_author,distinct_slot)
  WHERE active;
CREATE INDEX shelf_order ON books(space_id,created_at,id) WHERE active;
CREATE INDEX trash_order ON books(space_id,deleted_at DESC) WHERE NOT active;

CREATE TABLE editions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  book_id uuid NOT NULL,
  book_active boolean NOT NULL DEFAULT true,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 200),
  isbn13 text CHECK (isbn13 ~ '^97[89][0-9]{10}$'),
  ol_edition_id text CHECK (ol_edition_id ~ '^OL[0-9]+M$'),
  pages integer CHECK (pages BETWEEN 1 AND 100000),
  toc_source text NOT NULL CHECK (toc_source IN ('ol','paste','manual')),
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (space_id,book_id,id),
  FOREIGN KEY (space_id,book_id,book_active)
    REFERENCES books(space_id,id,active) ON UPDATE CASCADE
);
CREATE UNIQUE INDEX live_isbn ON editions(space_id,isbn13)
  WHERE book_active AND isbn13 IS NOT NULL;
CREATE UNIQUE INDEX live_edition ON editions(space_id,ol_edition_id)
  WHERE book_active AND ol_edition_id IS NOT NULL;
CREATE TABLE chapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL REFERENCES editions(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
  position integer NOT NULL CHECK (position>=0),
  retired_at timestamptz,
  UNIQUE (edition_id,id)
);
CREATE UNIQUE INDEX current_order ON chapters(edition_id,position) WHERE retired_at IS NULL;
CREATE TABLE tracking (
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id,user_id,book_id),
  FOREIGN KEY (space_id,user_id) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,book_id,edition_id) REFERENCES editions(space_id,book_id,id)
);
CREATE INDEX readers ON tracking(space_id,book_id,edition_id);
CREATE TABLE chapter_checks (
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id,user_id,book_id,edition_id,chapter_id),
  FOREIGN KEY (space_id,user_id,book_id) REFERENCES tracking(space_id,user_id,book_id),
  FOREIGN KEY (space_id,book_id,edition_id) REFERENCES editions(space_id,book_id,id),
  FOREIGN KEY (edition_id,chapter_id) REFERENCES chapters(edition_id,id)
);
CREATE INDEX checks_by_chapter ON chapter_checks(edition_id,chapter_id);
CREATE TABLE provider_cache (
  provider text NOT NULL CHECK (provider IN ('ol','google')),
  cache_key text NOT NULL,
  status smallint NOT NULL CHECK (status IN (200,404)),
  payload jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (provider,cache_key),
  CHECK (expires_at>fetched_at)
);
CREATE INDEX cache_expiry ON provider_cache(expires_at);
CREATE TABLE provider_gate (
  provider text PRIMARY KEY,
  next_at timestamptz NOT NULL
);
