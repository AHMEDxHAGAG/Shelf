# Creator-owned Google Drive storage

## What a space sees

1. Create a space or open **Google Drive storage** from the space menu. The primary owner chooses **Connect Google Drive** and approves Google’s consent screen. Shelf creates a private folder named `Shelf · <space name>` in My Drive.
2. Upload PDFs as usual. People with upload rights use the creator’s storage even when the creator is away. Readers choose **Continue with Google Drive** and may need to select the book in Google Picker. They should keep using the same Google account for that book.

Keep the folder private and use Shelf to replace books. Drive sharing can reveal Google identities, including email addresses. Readers can open a shared file outside Shelf and keep downloaded copies. Moving, editing or deleting an original in Drive can interrupt reading. Removing an attachment or space leaves the owner’s Drive files intact, including any incomplete or rejected uploads that reached Drive.

## Operator setup

- Apply migration `0030_space_drive` before serving the updated application. Keep legacy object storage configured during migration.
- In one Google Cloud project enable the Drive API and Google Picker API. Configure a web OAuth client, the exact JavaScript origin, and the redirect URI `<origin>/drive-return.html`. Request only [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Configure test users during testing. Check [Google’s refresh token expiry rules](https://developers.google.com/identity/protocols/oauth2#expiration) before rollout.
- Set `VITE_DRIVE_CLIENT_ID` and a browser key `VITE_DRIVE_PICKER_KEY` restricted to Google Picker and the app’s website at build time. The client ID must start with the Google project number. Set `VITE_DRIVE_CLIENT_ID` in the Go runtime too. Use the same origin for Shelf and the API.
- Set `DRIVE_ORIGIN` to the exact origin without a trailing slash, for example `https://shelf.example.org`. Set server secrets `DRIVE_CLIENT_SECRET` and `DRIVE_TOKEN_KEY`. Generate the latter once with `openssl rand -base64 32`. Back it up separately. Rotating it requires re-encryption or reconnecting spaces.
- Configure maintenance with the same two secrets and the GitHub variables `VITE_DRIVE_CLIENT_ID` and `DRIVE_ORIGIN`. Check that live maintenance runs with its database and cover storage settings. Never log OAuth codes, tokens, request bodies or upload URLs.
- Set `DRIVE_REQUIRE_CONNECTION=true` in the Go runtime to stop new uploads to the legacy provider. With the default false, unconnected spaces can still use legacy storage. Linked spaces always require Drive for new uploads. Missing browser settings hide setup.

Shelf starts a [resumable upload](https://developers.google.com/workspace/drive/api/guides/manage-uploads) with the creator’s encrypted offline authorization. A member gets a single-file upload URL. Their browser sends the PDF directly to Google. Treat the URL as sensitive until Google expires it. Shelf verifies ownership, folder, file ID, MIME type, size, SHA-256 and the PDF header before accepting the book. Existing upload and size limits still apply.

When a reader opens the book, Shelf checks current membership and uses the reader’s short-lived Google token to identify the account. The browser holds this token in memory. Shelf grants viewer access to that one file, preserving existing independent permissions. The browser downloads up to 50 MiB directly from Google and verifies the whole file against Shelf’s saved digest before rendering. First pages of large files can take longer to appear. Notes, bookmarks, progress, book metadata and membership stay in PostgreSQL.

## Tester rollout and rollback

1. Start with a disposable space, a creator and a second Google account. Verify folder ownership, browser PUT from the deployed origin, reader selection, both reader modes, annotated export and access revocation. Repeat with the creator signed out. Test the actual Google consent, browser CORS and Picker flows before moving tester content.
2. Have the primary owner connect the existing space and select **Copy existing PDFs**. Leave the window open. Each active PDF passes through the owner’s browser once from legacy storage to Drive. A failed transfer leaves the original active. Reopen the dialog to resume. Trashed books are excluded and can be migrated after restoration.
3. Check the remaining count, open a migrated book as a second member, and compare page position and notes. The migration changes the storage reference on the existing PDF row, preserving the PDF ID. The original object and its ETag remain available while the attachment is live. Storage savings on old objects require a separate, approved cleanup after verification.
4. To roll back a migrated attachment, pause edits, confirm the legacy object matches the saved size, hash and original ETag, and lock the space. In the same transaction mark the file’s grants for revocation, restore `edition_pdfs.storage_etag` from `drive_files.original_etag` for the matching attempt and current Drive ID, remove that migration mapping, and bump the space revision. Run maintenance and recheck the reader. Drive-only uploads have no legacy original. Copy and verify them separately before any schema rollback. The down migration refuses to discard active links.

On removal, replacement or trash, Shelf queues affected viewer permissions for removal. Cleanup runs in small batches after relevant requests and retries in scheduled maintenance. Removal is asynchronous. If Google authorization expires or is revoked, the owner may need to reconnect or remove viewers in Drive. Check the pending queue in `shelf.drive_grants` and maintenance logs. Keep the linked creator as an owner during transfers. Losing owner status suspends the connection and queues all managed grants for removal. A new owner does not inherit Google credentials or the files.
