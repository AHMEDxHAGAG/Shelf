ALTER TABLE shelf.tracking
  ADD COLUMN status text NOT NULL DEFAULT 'want_to_read'
    CHECK (status IN ('want_to_read', 'reading', 'paused', 'finished', 'dnf'));

WITH stats AS (
  SELECT
    t.space_id,
    t.user_id,
    t.book_id,
    (SELECT count(*) FROM shelf.chapters c
      WHERE c.edition_id = t.edition_id AND c.retired_at IS NULL) AS total,
    (SELECT count(*) FROM shelf.chapter_checks k
      JOIN shelf.chapters c ON (c.edition_id, c.id) = (k.edition_id, k.chapter_id)
      WHERE (k.space_id, k.user_id, k.book_id, k.edition_id) = (t.space_id, t.user_id, t.book_id, t.edition_id)
        AND c.retired_at IS NULL) AS done,
    t.current_page
  FROM shelf.tracking t
)
UPDATE shelf.tracking t
SET status = CASE
  WHEN s.total > 0 AND s.done >= s.total THEN 'finished'
  WHEN s.done > 0 OR s.current_page IS NOT NULL THEN 'reading'
  ELSE 'want_to_read'
END
FROM stats s
WHERE (t.space_id, t.user_id, t.book_id) = (s.space_id, s.user_id, s.book_id);
