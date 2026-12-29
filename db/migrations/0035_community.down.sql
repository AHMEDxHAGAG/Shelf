DO $$ BEGIN
 IF EXISTS(SELECT FROM shelf.spaces WHERE community IS NOT NULL)
 OR EXISTS(SELECT FROM shelf.books WHERE open_id IS NOT NULL)
 OR EXISTS(SELECT FROM shelf.community_reports) THEN
   RAISE EXCEPTION 'Preserve community data and roll back the application only';
 END IF;
END $$;
DROP TABLE shelf.community_reports;
ALTER TABLE shelf.books DROP COLUMN open_id;
ALTER TABLE shelf.presence_leases DROP COLUMN live_slot;
ALTER TABLE shelf.members DROP COLUMN permissions, DROP COLUMN banned;
ALTER TABLE shelf.spaces DROP COLUMN community;
