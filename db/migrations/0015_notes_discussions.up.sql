CREATE TABLE shelf.chapter_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (space_id, book_id) REFERENCES shelf.books(space_id, id) ON DELETE CASCADE,
  FOREIGN KEY (edition_id, chapter_id) REFERENCES shelf.chapters(edition_id, id) ON DELETE CASCADE
);

CREATE INDEX chapter_comments_book_chapter_idx
  ON shelf.chapter_comments (space_id, book_id, chapter_id, created_at, id);

CREATE TABLE shelf.chapter_comment_reactions (
  comment_id uuid NOT NULL REFERENCES shelf.chapter_comments(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  emoji text NOT NULL CHECK (emoji IN ('heart', 'lightbulb', 'laugh', 'bookmark')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id, emoji)
);

CREATE TABLE shelf.reading_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  edition_id uuid,
  chapter_id uuid,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('note', 'highlight')),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 4000),
  quote text CHECK (quote IS NULL OR char_length(quote) <= 2000),
  page_number integer CHECK (page_number IS NULL OR (page_number >= 1 AND page_number <= 100000)),
  is_shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (space_id, book_id) REFERENCES shelf.books(space_id, id) ON DELETE CASCADE,
  CHECK (chapter_id IS NULL OR edition_id IS NOT NULL)
);

CREATE INDEX reading_notes_book_user_idx
  ON shelf.reading_notes (space_id, book_id, user_id, created_at DESC, id DESC);
CREATE INDEX reading_notes_book_shared_idx
  ON shelf.reading_notes (space_id, book_id, created_at DESC, id DESC)
  WHERE is_shared;
