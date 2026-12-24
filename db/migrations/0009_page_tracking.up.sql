ALTER TABLE shelf.tracking
  DROP CONSTRAINT tracking_page_pair,
  ADD CONSTRAINT tracking_page_pair CHECK (page_chapter_id IS NULL OR current_page IS NOT NULL);

ALTER TABLE shelf.chapters
  ADD COLUMN start_page integer CHECK (start_page BETWEEN 1 AND 100000),
  ADD COLUMN end_page integer CHECK (end_page BETWEEN 1 AND 100000),
  ADD CONSTRAINT chapters_page_range CHECK (
    start_page IS NULL OR end_page IS NULL OR end_page >= start_page
  );
