-- Extend activity_events.kind to record soft-deletes (book_trashed) and
-- permanent deletions (book_purged). book_purged rows store book_id = NULL so
-- the audit entry survives permanent book deletion (book_id has ON DELETE CASCADE).
ALTER TABLE shelf.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_kind_check;

ALTER TABLE shelf.activity_events
  ADD CONSTRAINT activity_events_kind_check CHECK (kind IN (
    'book_added',
    'book_restored',
    'book_trashed',
    'book_purged',
    'member_joined',
    'book_started',
    'book_finished',
    'chapter_milestone'
  ));

ALTER TABLE shelf.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_purged_book_null_check;

ALTER TABLE shelf.activity_events
  ADD CONSTRAINT activity_events_purged_book_null_check CHECK (
    kind <> 'book_purged' OR book_id IS NULL
  );
