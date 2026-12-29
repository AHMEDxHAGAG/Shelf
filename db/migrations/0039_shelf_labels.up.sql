-- Labels follow the physical shelf across stack sections. A collection
-- binding belongs to this same space and disappears with the collection.
CREATE TABLE shelf.shelf_labels (
    space_id uuid NOT NULL REFERENCES shelf.spaces(id) ON DELETE CASCADE,
    target text NOT NULL CHECK (target ~ '^((rear|upper_r1)_bay_[1-8]|west_bay_[1-4])(_r[0-4])?$'),
    label text CHECK (length(trim(label)) BETWEEN 1 AND 32),
    collection_id uuid,
    auto_shelve boolean NOT NULL DEFAULT false,
    PRIMARY KEY (space_id, target),
    FOREIGN KEY (space_id, collection_id) REFERENCES shelf.collections(space_id, id) ON DELETE CASCADE,
    CHECK (collection_id IS NOT NULL OR (label IS NOT NULL AND NOT auto_shelve))
);
