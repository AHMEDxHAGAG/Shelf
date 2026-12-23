# Shelf

## Provider search and covers

Set `OPENLIBRARY_CONTACT_EMAIL` on the Go server for Open Library requests.
The server also accepts the `OPEN_LIBRARY_CONTACT` setting in the environment template.
Set `GOOGLE_BOOKS_API_KEY` to enable Google Books and `BLOB_READ_WRITE_TOKEN` to stage covers.
`BLOB_PUBLIC_HOST` can pin the expected public cover hostname.
The Vercel function and local development server use the same settings.
