ALTER TABLE shelf.tracking
  ADD COLUMN page_chapter_id uuid,
  ADD COLUMN current_page integer CHECK (current_page BETWEEN 1 AND 100000),
  ADD CONSTRAINT tracking_page_pair CHECK ((page_chapter_id IS NULL) = (current_page IS NULL)),
  ADD CONSTRAINT tracking_page_chapter FOREIGN KEY (edition_id, page_chapter_id)
    REFERENCES shelf.chapters(edition_id, id);
