# Midnight Shelf

Open `/library` from sign-in, the welcome page or the space picker. The **Public** button copies this link. Older `/spaces/midnight-shelf` links still work. The public space shares the main room, desk, chapter tracker, timer, Folio and private notes components. Select a book, walk to a seat, sit, then choose **Open book**. The public room uses a local avatar. It does not join a private presence channel or voice call.

## Provisioning

Apply migration 0037_public_library after 0036_book_purge_activity. On a disposable migrated database, run `SHELF_LIBRARY_TEST_DATABASE_URL=... go test ./cmd/provision-library`. For a reviewed installation, set DATABASE_URL_DIRECT, SHELF_REFERENCE_SPACE (a space owned by Mostafa Mahmoud), and SHELF_AHMED_PROFILE (Ahmed Hagag's verified ID). Run `go run ./cmd/provision-library` to check both IDs and preview the count in a rolled-back transaction. Only an explicit `-apply` commits it. Re-running refuses changed owners or catalog content.

Both principals can use **Curate** to edit an edition, set a subject, add or remove titles, change order or rename the collection. Apply edits before publishing. Publication checks both the session principal and collection version. No email, profile key or private space identifier appears in the public catalog. Owner access does not confer access to anyone else's reading records.

## Editions

The curated library uses `public/midnight-shelf.json` (800 verified open-license editions across 14 subject plaques: 551 PDF, 235 XHTML, and 14 EPUB, with 800 verified raster covers and 603 Tables of Contents). Community spaces retain their own `public/classics.json` index.

Run `node scripts/import-library.mjs path/to/reviewed.json --write` with Node 24. Run without arguments to validate the checked-in manifest. Input may be an array or an object containing `books` or `catalog`. Writing regenerates both `public/midnight-shelf.json` and the compact server allowlist `internal/app/public_library_allowlist.json` so both stay synchronized. Review rights, attribution, actual contents, CORS and range support before admission. Structural validation alone cannot verify a license.

Each edition has `title`, `author`, `subject`, `license`, `sourceUrl`, `streamUrl`, `format`, `coverUrl`, and `chapters` (array of `{ title, page }` where `page` may be a 1-based integer or `null`; editions without a table of contents use `[]`). Include `pages`, `size` in bytes for custom PDF ranges, `isbn`, `publisher`, `attribution`, `description`, `corsDirect`, `coverCorsDirect`, and `supportsRange` when available. Use stable immutable stream URLs. Changing one creates a new reading identity. For multi-file XHTML specify `file` relative to `streamUrl` or an absolute `url` per chapter. Text editions paginate on opening. EPUB follows the package spine with strict active-content stripping. The text adapter renders text, not publisher CSS, interactive content or embedded figures. The SICP cover is a reduced first-page rendering of the linked CC BY-SA 4.0 PDF.

CORS-enabled editions (`466/800`) stream straight from the publisher. Non-CORS editions (`334/800`) and non-CORS cover hosts stream through the strictly catalog-allowlisted, read-only Go proxy (`/api/v1/public/library/stream/{bookId}` and `/api/v1/public/library/cover/{bookId}`), which looks up `bookId` solely in the embedded manifest, enforces HTTPS + public-IP-only DNS/redirect checks, rejects arbitrary URLs and query parameters, and forwards HTTP `Range`/`If-Range` (`206 Partial Content`) with zero Google Drive or Neon storage. A packaged catalog bootstraps unprovisioned environments. The database catalog takes precedence once provisioned.

## Personal state

In the reader, open **Book settings** (under **More reader controls** on phones). Angle and paper choices follow the account across both private and public books on this device. Binding and reading direction stay with each book. Flat mode offers paper and reading direction.

Guest data is local to the browser profile, shared by visitors using that profile. Signing in uses separate account data. The library does not silently assign a guest's notes to the next person who signs in. Signed-in records are partitioned by authenticated subject and resource, with conditional versioned writes. Public study sessions are personal to this collection. The private-space study leaderboard is separate.

Desktop and mobile captures are in [public-collection](public-collection/).

## Public rooms and trust in 0.20

Guest exploration is local and read-only, including Midnight Shelf. Open the public directory at `/spaces?view=public`. Directory credits come from the optional public curator field. No account names are inferred. Add to my shelf sends a catalog ID, checks Add Books and private visibility under the destination lock and creates independent metadata and chapter records. Reading still depends on the public source. Private files, reading state and annotations stay in their original space.

For listed community spaces, Shelf applies the following rules on the server.

| Reader | Access |
|---|---|
| Guest | Read public metadata and explore an isolated copy. No live presence. |
| Signed-in member | After explicit join, enter the 36-seat room, move and read. Social sending is locked. |
| Returning reader | After 24 hours of membership and a saved page or chapter check, use only the chat and emotes enabled by the owner. This signal is a delay against drive-by abuse, not identity verification. |
| Individually approved member | Use the exact tools granted by the owner. Voice signaling requires explicit microphone or camera approval. Device permission and joining are separate. |
| Owner | Grant individual permissions, revoke social access, pause all member communication, review reports or ban. Use defaults removes an override. |

Pause takes precedence over explicit grants. Revoking or changing rights clears presence leases. Audio links are peer-to-peer, so established connections can take until client refresh or lease expiry to disconnect. Room presence remains available for quiet reading. Private rooms retain their existing membership policy. The hosted application logs successful decisions with actor, space, target, action and permission settings, without chat text or SDP. These operational logs follow host retention. They are not an immutable case history.

Chat has a three-second cooldown across tabs. Presence and board requests have separate rate budgets of 360 and 240 per minute respectively, plus per-IP ceilings. A ban removes access and prevents rejoining. Separate kick-only controls and a delegated moderator role remain outside this release.
