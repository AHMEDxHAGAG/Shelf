-- Personal per-user PDF annotations, highlights, and bookmarks.
-- Scoped strictly to (edition_pdf.id, user_id); private by default, never shared.
-- Chapter start_page/end_page boundaries are added by 0009_page_tracking.
CREATE TABLE shelf.pdf_annotations (
  pdf_id uuid NOT NULL REFERENCES shelf.edition_pdfs(id) ON DELETE CASCADE,
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  bookmarks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(bookmarks) = 'array'),
  pages jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(pages) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pdf_id, user_id),
  FOREIGN KEY (space_id, user_id) REFERENCES shelf.members(space_id, user_id)
);
CREATE INDEX pdf_annotations_space_user ON shelf.pdf_annotations(space_id, user_id);
