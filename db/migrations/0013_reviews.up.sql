CREATE TABLE shelf.book_reviews (
  space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  rating numeric(2,1) NOT NULL CHECK (rating >= 0.5 AND rating <= 5.0 AND (rating * 2) = floor(rating * 2)),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  has_spoilers boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, book_id, user_id),
  FOREIGN KEY (space_id, book_id) REFERENCES shelf.books(space_id, id) ON DELETE CASCADE
);

CREATE INDEX book_reviews_space_book ON shelf.book_reviews (space_id, book_id);
CREATE INDEX book_reviews_user ON shelf.book_reviews (user_id);
