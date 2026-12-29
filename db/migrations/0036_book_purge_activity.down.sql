DELETE FROM shelf.activity_events
  WHERE kind IN ('book_trashed', 'book_purged');

ALTER TABLE shelf.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_purged_book_null_check;

ALTER TABLE shelf.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_kind_check;

ALTER TABLE shelf.activity_events
  ADD CONSTRAINT activity_events_kind_check CHECK (kind IN (
    'book_added',
    'book_restored',
    'member_joined',
    'book_started',
    'book_finished',
    'chapter_milestone'
  ));
