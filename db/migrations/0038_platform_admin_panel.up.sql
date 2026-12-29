-- 0038_platform_admin_panel.up.sql
-- Platform super-admin RBAC, immutable append-only audit log, singleton platform
-- settings, profile lifecycle/security fields, and space archive metadata.

CREATE TABLE shelf.platform_admins (
  user_id text PRIMARY KEY REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'super_admin' CHECK (role IN ('super_admin')),
  granted_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500)
);

CREATE TABLE shelf.admin_audit_log (
  id bigserial PRIMARY KEY,
  actor_id text NOT NULL REFERENCES shelf.profiles(id),
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 1 AND 100),
  target_type text NOT NULL CHECK (char_length(trim(target_type)) BETWEEN 1 AND 64),
  target_id text CHECK (target_id IS NULL OR char_length(target_id) <= 256),
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 1000),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash text CHECK (ip_hash IS NULL OR char_length(ip_hash) <= 128),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_audit_log_created_idx
  ON shelf.admin_audit_log (created_at DESC, id DESC);
CREATE INDEX admin_audit_log_actor_idx
  ON shelf.admin_audit_log (actor_id, id DESC);
CREATE INDEX admin_audit_log_target_idx
  ON shelf.admin_audit_log (target_type, target_id, id DESC);

CREATE FUNCTION shelf.prevent_admin_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'shelf.admin_audit_log is append-only';
END;
$$;

CREATE TRIGGER admin_audit_log_immutable
  BEFORE UPDATE OR DELETE ON shelf.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION shelf.prevent_admin_audit_mutation();

CREATE TABLE shelf.platform_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  signups_enabled boolean NOT NULL DEFAULT true,
  invites_enabled boolean NOT NULL DEFAULT true,
  public_spaces_enabled boolean NOT NULL DEFAULT true,
  maintenance_banner text NOT NULL DEFAULT '' CHECK (char_length(maintenance_banner) <= 500),
  updated_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO shelf.platform_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE shelf.profiles
  ADD COLUMN email text CHECK (email IS NULL OR char_length(email) <= 320),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN last_seen_at timestamptz,
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_reason text CHECK (suspended_reason IS NULL OR char_length(suspended_reason) <= 1000),
  ADD COLUMN suspended_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  ADD COLUMN token_revoked_after timestamptz,
  ADD CONSTRAINT profiles_suspension_check CHECK (
    suspended_at IS NOT NULL OR (suspended_reason IS NULL AND suspended_by IS NULL)
  );

UPDATE shelf.profiles SET created_at = synced_at;

CREATE INDEX profiles_email_lower_idx
  ON shelf.profiles (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX profiles_created_at_idx
  ON shelf.profiles (created_at DESC, id);
CREATE INDEX profiles_last_seen_idx
  ON shelf.profiles (last_seen_at DESC) WHERE last_seen_at IS NOT NULL;
CREATE INDEX profiles_suspended_idx
  ON shelf.profiles (suspended_at DESC) WHERE suspended_at IS NOT NULL;

ALTER TABLE shelf.spaces
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by text REFERENCES shelf.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT spaces_archive_check CHECK (
    archived_at IS NOT NULL OR archived_by IS NULL
  );

CREATE INDEX spaces_archived_at_idx
  ON shelf.spaces (archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX spaces_created_at_idx
  ON shelf.spaces (created_at DESC, id);
