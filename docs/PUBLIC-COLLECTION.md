# Midnight Shelf

Open `/library` from sign-in, the welcome page or the space picker. The **Public** button copies this link. Older `/spaces/midnight-shelf` links still work. The public space shares the main room, desk, chapter tracker, timer, Folio and private notes components. Select a book, walk to a seat, sit, then choose **Open book**. The public room uses a local avatar. It does not join a private presence channel or voice call.

## Provisioning

Apply migration 0036 after 0035_community. On a disposable migrated database, run `SHELF_LIBRARY_TEST_DATABASE_URL=... go test ./cmd/provision-library`. For a reviewed installation, set DATABASE_URL_DIRECT, SHELF_REFERENCE_SPACE (a space owned by Mostafa Mahmoud), and SHELF_AHMED_PROFILE (Ahmed Hagag's verified ID). Run `go run ./cmd/provision-library` to check both IDs and preview the count in a rolled-back transaction. Only an explicit `-apply` commits it. Re-running refuses changed owners or catalog content.

Both principals can use **Curate** to edit an edition, set a subject, add or remove titles, change order or rename the collection. Apply edits before publishing. Publication checks both the session principal and collection version. No email, profile key or private space identifier appears in the public catalog. Owner access does not confer access to anyone else's reading records.

## Editions

The curated library uses `public/midnight-shelf.json`. Community spaces retain their own `public/classics.json` index.

Run `node scripts/import-library.mjs path/to/reviewed.json --write` with Node 24. Run without arguments to validate the checked-in manifest. Input may be an array or an object containing books or catalog. Review rights, attribution, actual contents, CORS and range support before admission. Structural validation alone cannot verify a license.

Each edition has title, author, subject, license, sourceUrl, streamUrl, format, coverUrl and chapters (title and one-based page). Include pages, size in bytes for custom PDF ranges, isbn, publisher, attribution and description when available. Use stable immutable stream URLs. Changing one creates a new reading identity. For multi-file XHTML specify file relative to streamUrl or an absolute url per chapter. Text editions paginate on opening. Their initial page hints are chapter ordinals until typesetting. EPUB follows the package spine. The text adapter renders text, not publisher CSS, interactive content or embedded figures. The SICP cover is a reduced first-page rendering of the linked CC BY-SA 4.0 PDF.

The browser requests publisher content directly. No server-side URL fetcher, storage upload, Drive link or private PDF route is involved. Publishers must permit cross-origin reads. A packaged catalog bootstraps unprovisioned environments. The database catalog takes precedence once provisioned.

## Personal state

In the reader, open **Book settings** (under **More reader controls** on phones). Angle and paper choices follow the account across both private and public books on this device. Binding and reading direction stay with each book. Flat mode offers paper and reading direction.

Guest data is local to the browser profile, shared by visitors using that profile. Signing in uses separate account data. The library does not silently assign a guest's notes to the next person who signs in. Signed-in records are partitioned by authenticated subject and resource, with conditional versioned writes. Public study sessions are personal to this collection. The private-space study leaderboard is separate.

Desktop and mobile captures are in [public-collection](public-collection/).
