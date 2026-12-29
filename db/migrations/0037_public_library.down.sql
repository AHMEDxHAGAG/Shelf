DROP TABLE shelf.library_reading;
-- Never silently erase a populated launch collection on downgrade.
DO $$ BEGIN
  IF EXISTS (SELECT FROM shelf.public_libraries) THEN
    RAISE EXCEPTION 'Archive the public library before reverting its schema';
  END IF;
END $$;
DROP FUNCTION shelf.set_library_visibility(text,text,text);
DROP VIEW shelf.public_library_owners;
DROP TABLE shelf.public_libraries;
