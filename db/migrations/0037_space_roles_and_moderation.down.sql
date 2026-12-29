DELETE FROM shelf.activity_events
WHERE kind IN ('member_kicked', 'member_banned', 'member_unbanned', 'member_restricted');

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
    'chapter_milestone'
  ));

DROP TABLE shelf.member_restrictions;
DROP TABLE shelf.space_bans;

DROP TRIGGER sync_member_role ON shelf.members;
DROP FUNCTION shelf.sync_member_role();

ALTER TABLE shelf.members
  DROP CONSTRAINT members_owner_role_sync,
  DROP CONSTRAINT members_role_check,
  DROP COLUMN can_moderate,
  DROP COLUMN role;
