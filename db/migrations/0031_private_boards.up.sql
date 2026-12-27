-- Independent of public profiles, room boards and PDF files. Replacing a PDF
-- does not replace the reader's private book notes.
CREATE TABLE shelf.private_boards (
    space_id uuid NOT NULL,
    book_id uuid NOT NULL,
    user_id text NOT NULL,
    revision bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (book_id, user_id),
    FOREIGN KEY (space_id, book_id) REFERENCES shelf.books(space_id, id) ON DELETE CASCADE,
    FOREIGN KEY (space_id, user_id) REFERENCES shelf.members(space_id, user_id) ON DELETE CASCADE
);
CREATE INDEX private_boards_member ON shelf.private_boards(space_id, user_id);

CREATE TABLE shelf.private_board_elements (
    book_id uuid NOT NULL,
    user_id text NOT NULL,
    element_id text COLLATE "C" NOT NULL,
    element_json jsonb NOT NULL,
    PRIMARY KEY (book_id, user_id, element_id),
    FOREIGN KEY (book_id, user_id) REFERENCES shelf.private_boards ON DELETE CASCADE
);
