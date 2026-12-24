UPDATE shelf.tracking
  SET current_page = NULL
  WHERE page_chapter_id IS NULL AND current_page IS NOT NULL;

ALTER TABLE shelf.tracking
  DROP CONSTRAINT tracking_page_pair,
  ADD CONSTRAINT tracking_page_pair CHECK ((page_chapter_id IS NULL) = (current_page IS NULL));

ALTER TABLE shelf.chapters
  DROP CONSTRAINT chapters_page_range,
  DROP COLUMN end_page,
  DROP COLUMN start_page;
