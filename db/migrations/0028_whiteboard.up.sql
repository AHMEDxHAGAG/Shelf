CREATE TABLE shelf.room_whiteboards (
    space_id uuid PRIMARY KEY REFERENCES shelf.spaces(id) ON DELETE CASCADE,
    background_color text NOT NULL DEFAULT '#fcfaf5' CHECK (background_color ~ '^#[0-9a-fA-F]{6}$'),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    reset_revision bigint NOT NULL DEFAULT 0 CHECK (reset_revision >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shelf.room_whiteboard_elements (
    space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
    element_id text NOT NULL CHECK (char_length(element_id) BETWEEN 1 AND 128),
    created_by text NOT NULL,
    element_json jsonb NOT NULL,
    element_version integer NOT NULL DEFAULT 0 CHECK (element_version >= 0),
    element_version_nonce bigint NOT NULL DEFAULT 0,
    is_deleted boolean NOT NULL DEFAULT false,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (space_id, element_id)
);

CREATE INDEX room_whiteboard_elements_space_updated_idx
    ON shelf.room_whiteboard_elements (space_id, updated_at);
