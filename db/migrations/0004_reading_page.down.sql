ALTER TABLE shelf.tracking
  DROP CONSTRAINT tracking_page_chapter,
  DROP CONSTRAINT tracking_page_pair,
  DROP COLUMN page_chapter_id,
  DROP COLUMN current_page;
