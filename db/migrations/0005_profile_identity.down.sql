UPDATE shelf.profiles SET avatar_url = NULL WHERE avatar_id IS NOT NULL;
ALTER TABLE shelf.profiles
  DROP COLUMN custom_display_name,
  DROP COLUMN avatar_id,
  DROP COLUMN avatar_image;
