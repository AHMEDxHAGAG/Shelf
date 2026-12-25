DROP TABLE IF EXISTS shelf.collection_books;
DROP TABLE IF EXISTS shelf.collections;

DROP INDEX IF EXISTS shelf.books_series_order;
DROP INDEX IF EXISTS shelf.books_tags_gin;

ALTER TABLE shelf.books
  DROP COLUMN IF EXISTS series_number,
  DROP COLUMN IF EXISTS series_name,
  DROP COLUMN IF EXISTS tags;
