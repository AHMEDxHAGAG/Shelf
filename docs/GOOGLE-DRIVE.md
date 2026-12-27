# Creator-owned Google Drive storage

## What a space sees

1. Create a space or open **Google Drive storage** from the space menu. The primary owner chooses **Connect Google Drive** and approves Google’s consent screen. Shelf creates a private folder named `Shelf · <space name>` in My Drive.
2. Upload PDFs as usual. People with upload rights use the creator’s storage even when the creator is away. Readers open the book automatically with their existing Shelf session. A progress indicator shows the transfer and a failed download offers a retry.

Keep the folder private and use Shelf to replace books. Existing direct Drive shares can reveal Google identities, including email addresses. Readers can open a shared file outside Shelf and keep downloaded copies. Moving, editing or deleting an original in Drive can interrupt reading. Removing an attachment or space leaves the owner’s Drive files intact, including any incomplete or rejected uploads that reached Drive.

## Operator setup

- Apply migration `0030_space_drive` before serving the updated application. Keep legacy object storage configured during migration.
- In one Google Cloud project enable the Drive API. Configure a web OAuth client, the exact JavaScript origin, and the redirect URI `<origin>/drive-return.html`. Request only [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Configure test users during testing. Check [Google’s refresh token expiry rules](https://developers.google.com/identity/protocols/oauth2#expiration) before rollout.
- Set `VITE_DRIVE_CLIENT_ID` at build time and in the Go runtime. Use the same origin for Shelf and the API. The current reader does not need a Picker key.
- Set `DRIVE_ORIGIN` to the exact origin without a trailing slash, for example `https://shelf.example.org`. Set server secrets `DRIVE_CLIENT_SECRET` and `DRIVE_TOKEN_KEY`. Generate the latter once with `openssl rand -base64 32`. Back it up separately. Rotating it requires re-encryption or reconnecting spaces.
- Configure maintenance with the same two secrets and the GitHub variables `VITE_DRIVE_CLIENT_ID` and `DRIVE_ORIGIN`. Check that live maintenance runs with its database and cover storage settings. Never log OAuth codes, tokens, request bodies or upload URLs.
- Set `DRIVE_REQUIRE_CONNECTION=true` in the Go runtime to stop new uploads to the legacy provider. With the default false, unconnected spaces can still use legacy storage. Linked spaces always require Drive for new uploads. Missing browser settings hide setup.

Shelf starts a [resumable upload](https://developers.google.com/workspace/drive/api/guides/manage-uploads) with the creator’s encrypted offline authorization. A member gets a single-file upload URL. Their browser sends the PDF directly to Google. Treat the URL as sensitive until Google expires it. Shelf verifies ownership, folder, file ID, MIME type, size, SHA-256 and the PDF header before accepting the book. Existing upload and size limits still apply.

Shelf checks current membership, the active attachment and the creator’s Drive connection for each range. It verifies the Drive owner, folder, file type, size and checksum and streams up to 2 MiB at a time through the authenticated PDF content route. No new Google permissions are created by this reader. The browser downloads up to 50 MiB and verifies the full SHA-256 digest before rendering. Verified bytes are reused in the current signed-in tab for up to six PDFs within 96 MiB. Reopening checks Shelf membership and the current attachment without fetching PDF bytes. Closing or reloading the tab, signing out, switching accounts or eviction means another download. The cache does not support offline reading. The backend does not retain the downloaded PDF. Notes, bookmarks, progress, book metadata and membership stay in PostgreSQL.

The older `/drive/read` route remains available for clients that request a direct file grant. Existing viewer permissions and cleanup jobs are preserved.

## Publishing Google OAuth

Publishing the Drive OAuth app lets people outside the tester list authorize Shelf. Space membership and file permissions still apply. In Google Auth Platform, check that **Data Access** lists only `drive.file` for this integration. Under **Branding**, supply the public homepage, privacy policy and terms links on the authorized domain. See [Google’s branding requirements](https://support.google.com/cloud/answer/15549049).

Before publishing, review the policies for your deployment and open all three pages signed out. The supplied pages at `/privacy.html` and `/terms.html` describe the Shelf deployment. Adapt the operator, contact details and data practices if you host your own instance. Once the links work, choose **Audience → Publish app** and confirm **In production** after reloading. Check **Verification Center** separately. If an existing test connection expires, have the creator reconnect Drive.

## Tester rollout and rollback

1. Start with a disposable space, a creator and a second Google account. Verify folder ownership, browser PUT from the deployed origin, automatic reading without a Drive sign-in, both reader modes, annotated export and access revocation. Repeat with the creator signed out. Test the actual creator consent and browser upload flows before moving tester content.
2. Have the primary owner connect the existing space and select **Copy existing PDFs**. Leave the window open. Each active PDF passes through the owner’s browser once from legacy storage to Drive. A failed transfer leaves the original active. Reopen the dialog to resume. Trashed books are excluded and can be migrated after restoration.
3. Check the remaining count, open a migrated book as a second member, and compare page position and notes. The migration changes the storage reference on the existing PDF row, preserving the PDF ID. The original object and its ETag remain available while the attachment is live. Storage savings on old objects require a separate, approved cleanup after verification.
4. To roll back a migrated attachment, pause edits, confirm the legacy object matches the saved size, hash and original ETag, and lock the space. In the same transaction mark the file’s grants for revocation, restore `edition_pdfs.storage_etag` from `drive_files.original_etag` for the matching attempt and current Drive ID, remove that migration mapping, and bump the space revision. Run maintenance and recheck the reader. Drive-only uploads have no legacy original. Copy and verify them separately before any schema rollback. The down migration refuses to discard active links.

On removal, replacement or trash, Shelf queues affected viewer permissions for removal. Cleanup runs in small batches after relevant requests and retries in scheduled maintenance. Removal is asynchronous. If Google authorization expires or is revoked, the owner may need to reconnect or remove viewers in Drive. Check the pending queue in `shelf.drive_grants` and maintenance logs.

## Ownership and storage

Only the space owner can change roles, connect storage or initiate a transfer. Admins can manage books and issue their own invitations. They cannot manage people, change the owner or access Drive credentials. Google offline authorization lets the server refresh access when the owner is away. Revocation, expiry, a disabled account, or a missing or modified file can still interrupt access. Reconnect using the original account if authorization lapses.

In **Members**, choose **Transfer ownership**, select the recipient and decide whether to leave or stay as a Reader. A space without Drive or PDFs transfers immediately. Move any legacy PDFs to Drive first, including those in archived books.

For a connected space, the recipient opens **Members** and chooses **Accept and connect Drive** using a different Drive account. The request expires after 24 hours. Shelf streams one PDF per step, checks the destination folder, ownership, type, size, digest and PDF header, then changes the storage references and sole owner together. Reading continues through the original connection during the copy. Pause new uploads near completion. For a network interruption, reopen **Members** to resume. If membership changes, cancel and reissue the request.

Original files stay in the previous owner’s Drive. Copies already made remain in the recipient’s Drive even on cancellation. Shelf removes legacy viewer grants it managed before switching accounts. Neither Drive refresh token is sent to the other person.

## Bulk import storage decision

Bulk import uses the same private upload path as a single book. Each PDF is linked to a space, book and edition, with individual progress and retry. In connected spaces, files go to the creator’s Drive. The reader checks membership on each request. Uploads never require a publicly readable file. Existing legacy storage remains available for installations that enable it.

Keep Drive as the primary storage provider. Cloudinary would require a second set of access rules, authenticated delivery and centralized storage and bandwidth billing. For example, 100 spaces holding 20 PDFs of 8 MiB each require about 15.6 GiB of storage. Ten full reads per PDF each month would deliver about 156 GiB before caching. Drive distributes the storage across creators. Shelf still bears server traffic for downloads and transfers. Reconsider a second provider if there is a funded budget or evidence that Drive availability is limiting adoption.

For a budgeting example using [Cloudinary’s credit rules](https://cloudinary.com/documentation/billing_and_plans), assume 1 credit per GB stored and 1 per GB delivered. In decimal units the example above uses 16.78 GB stored plus 167.77 GB delivered, about 185 credits before transformations, backups or retries. Confirm the actual plan and raw PDF delivery terms before estimating cost.
