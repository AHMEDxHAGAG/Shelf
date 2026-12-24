ALTER TABLE shelf.profiles
  ADD COLUMN custom_display_name boolean NOT NULL DEFAULT false,
  ADD COLUMN avatar_id uuid UNIQUE,
  ADD COLUMN avatar_image bytea,
  ADD CONSTRAINT avatar_image_pair CHECK ((avatar_id IS NULL) = (avatar_image IS NULL)),
  ADD CONSTRAINT avatar_image_size CHECK (octet_length(avatar_image) BETWEEN 1 AND 96000);
