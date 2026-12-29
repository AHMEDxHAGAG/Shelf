-- 0038_platform_admin_panel.down.sql

DROP INDEX IF EXISTS shelf.spaces_created_at_idx;
DROP INDEX IF EXISTS shelf.spaces_archived_at_idx;
ALTER TABLE shelf.spaces
  DROP CONSTRAINT IF EXISTS spaces_archive_check,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS archived_at;

DROP INDEX IF EXISTS shelf.profiles_suspended_idx;
DROP INDEX IF EXISTS shelf.profiles_last_seen_idx;
DROP INDEX IF EXISTS shelf.profiles_created_at_idx;
DROP INDEX IF EXISTS shelf.profiles_email_lower_idx;
ALTER TABLE shelf.profiles
  DROP CONSTRAINT IF EXISTS profiles_suspension_check,
  DROP COLUMN IF EXISTS token_revoked_after,
  DROP COLUMN IF EXISTS suspended_by,
  DROP COLUMN IF EXISTS suspended_reason,
  DROP COLUMN IF EXISTS suspended_at,
  DROP COLUMN IF EXISTS last_seen_at,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS email;

DROP TABLE IF EXISTS shelf.platform_settings;
DROP TRIGGER IF EXISTS admin_audit_log_immutable ON shelf.admin_audit_log;
DROP FUNCTION IF EXISTS shelf.prevent_admin_audit_mutation();
DROP TABLE IF EXISTS shelf.admin_audit_log;
DROP TABLE IF EXISTS shelf.platform_admins;
