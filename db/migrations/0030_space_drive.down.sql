DO $$
BEGIN
  IF EXISTS (SELECT FROM shelf.drive_spaces) OR EXISTS (SELECT FROM shelf.edition_pdfs WHERE storage_etag LIKE 'drive:%') THEN
    RAISE EXCEPTION 'Restore Drive PDFs and revoke grants before rollback';
  END IF;
END $$;
DROP TRIGGER drive_book_trash ON shelf.editions;
DROP TRIGGER drive_pdf_retire ON shelf.edition_pdfs;
DROP TRIGGER drive_member_delete ON shelf.members;
DROP TRIGGER drive_member_leave ON shelf.members;
DROP FUNCTION shelf.drive_revoke();
DROP TABLE shelf.drive_grants, shelf.drive_files, shelf.drive_spaces;
