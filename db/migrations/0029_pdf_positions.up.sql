CREATE TABLE shelf.pdf_positions (
    pdf_id uuid NOT NULL REFERENCES shelf.edition_pdfs(id) ON DELETE CASCADE,
    space_id uuid NOT NULL,
    user_id text NOT NULL,
    page integer NOT NULL CHECK (page BETWEEN 1 AND 100000),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pdf_id, user_id),
    FOREIGN KEY (space_id, user_id) REFERENCES shelf.members(space_id, user_id) ON DELETE CASCADE
);
CREATE INDEX pdf_positions_member ON shelf.pdf_positions(space_id, user_id);
