DROP TRIGGER edition_pdf_cleanup ON shelf.edition_pdfs;
DROP FUNCTION shelf.queue_pdf_cleanup();
DROP TABLE shelf.edition_pdfs;
DROP TABLE shelf.pdf_upload_attempts;
