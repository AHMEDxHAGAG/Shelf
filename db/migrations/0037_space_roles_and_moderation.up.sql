-- Phase 3 & 4: Full space role hierarchy (owner, co_owner, editor, member, guest)
-- and real-time space moderation (bans, member restrictions, moderation activity kinds).
-- Preserves spaces.owner_witness, shelf.one_space_owner, and shelf.drive_spaces.owner_id.

ALTER TABLE shelf.members
  ADD COLUMN role text,
  ADD COLUMN can_moderate boolean NOT NULL DEFAULT false;

-- Backfill least-privilege canonical roles from existing flags.
-- Former admins with is_owner=false become 'editor' (preserving all flag values);
-- primary owners remain 'owner' with can_moderate=true.
UPDATE shelf.members
SET
  role = CASE
    WHEN is_owner THEN 'owner'
    WHEN can_add_books OR can_edit_books OR can_delete_books THEN 'editor'
    WHEN can_track_progress THEN 'member'
    ELSE 'guest'
  END,
  can_moderate = is_owner;

ALTER TABLE shelf.members
  ALTER COLUMN role SET NOT NULL,
  ALTER COLUMN role SET DEFAULT 'member',
  ADD CONSTRAINT members_role_check
    CHECK (role IN ('owner', 'co_owner', 'editor', 'member', 'guest')),
  ADD CONSTRAINT members_owner_role_sync
    CHECK ((role = 'owner') = is_owner);

-- Keep legacy SQL writers that only toggle is_owner aligned with role='owner'.
CREATE FUNCTION shelf.sync_member_role() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_owner THEN
      NEW.role := 'owner';
      NEW.can_moderate := true;
    END IF;
  ELSIF NEW.is_owner IS DISTINCT FROM OLD.is_owner THEN
    IF NEW.is_owner THEN
      NEW.role := 'owner';
      NEW.can_moderate := true;
    ELSIF NEW.role = 'owner' THEN
      NEW.role := 'member';
      NEW.can_moderate := false;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sync_member_role
  BEFORE INSERT OR UPDATE ON shelf.members
  FOR EACH ROW EXECUTE FUNCTION shelf.sync_member_role();

CREATE TABLE shelf.space_bans (
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  banned_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  PRIMARY KEY (space_id, user_id),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);

CREATE INDEX space_bans_active_idx
  ON shelf.space_bans (space_id, created_at DESC);

CREATE TABLE shelf.member_restrictions (
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  voice_muted_until timestamptz,
  voice_muted_forever boolean NOT NULL DEFAULT false,
  chat_muted_until timestamptz,
  chat_muted_forever boolean NOT NULL DEFAULT false,
  whiteboard_locked boolean NOT NULL DEFAULT false,
  radio_locked boolean NOT NULL DEFAULT false,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  updated_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);

DO $$
DECLARE cname text;
BEGIN
  FOR cname IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'shelf.activity_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE shelf.activity_events DROP CONSTRAINT %I', cname);
  END LOOP;
END $$;

ALTER TABLE shelf.activity_events
  ADD CONSTRAINT activity_events_kind_check CHECK (kind IN (
    'book_added',
    'book_restored',
    'member_joined',
    'book_started',
    'book_finished',
    'chapter_milestone',
    'member_kicked',
    'member_banned',
    'member_unbanned',
    'member_restricted'
  ));
