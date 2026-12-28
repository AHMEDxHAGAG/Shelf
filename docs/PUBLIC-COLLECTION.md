# Shelf Public 3D Library

Open [/classics.html](/classics.html) from the sign-in screen or signed-in header. This provides Shelf's walkable public 3D reading room for #218 using Shelf's real Three.js library architecture, lighting, furniture, movement controls, and physical bookshelves in a strictly isolated **public read-only guest mode**. The share link and social card assume `https://readonshelf.vercel.app`. Confirm that host before release.

## Public boundary & guest restrictions

The release artifact is an explicit catalog of 254 reviewed, public open-source / open-license editions shelved by subject inside Shelf's real 3D room, with real book covers/bindings and physical shelf-edge category holders mounted directly along the front lip of each wooden shelf. All other spaces stay private.

Compared to a signed-in Shelf account, **guest mode is strictly read-only and isolated**:

- **No authentication or private API calls:** The public entry (`/classics.html` -> `src/publicMain.tsx`) does not mount `AuthProvider`, call `/api/*`, parse space or book IDs from the URL, expose a download proxy, or access Google Drive or Neon storage.
- **No multiplayer seats, microphone, chat, or shared mutations:** Guests explore the 3D room purely client-side without occupying any server-side multiplayer seat. Microphone/voice, room chat, emotes, book handoffs, shared radio, and Excalidraw whiteboard editing are disabled.
- **No catalog edits or persistence:** Guests cannot add, edit, move, or delete books, upload PDFs, create collections, save notes/progress, or manage members/invites. Signing in with a Shelf account is required for private spaces, personal uploads, markup/notes, and study groups.
- **Trust policy for future shared public spaces:** Even if interactive social features are later introduced for signed-in visitors in a shared public space, entering the room alone must never unlock unrestricted capabilities—especially microphone/voice, shared whiteboard editing, or open chat. Interactive permissions in public spaces should be earned progressively through account verification, trust signals (such as time spent in the space and reading activity), and owner/moderator controls.

The only same-origin data sources are the static 3D room manifest/assets (`/library/*`) and the versioned static catalog (`/classics.json`) in this repository. Search, subject filtering, and shelf jumping run client-side. Remove a title from the catalog and release again to withdraw it. Purge the CDN copy for urgent removals.

Each reader tab starts at most two section requests per second, cancels superseded selections, and streams directly from verified publisher sources on demand. Before an X announcement, configure and test edge rate limits on the public assets in Vercel.

## Edition review

- The catalog records the edition, authors, publisher, license, evidence, and original source. Standard Ebooks links point to immutable publisher repository commits (`raw.githubusercontent.com/standardebooks/...`). The OPF contains the rights statement, authors and contributors, source references, and ordered text manifest. The US public-domain assessment applies to the underlying work and translation; Standard Ebooks dedicates its editorial work under CC0. [Publisher policy](https://standardebooks.org/about/standard-ebooks-and-the-public-domain). Outside the US check local rights. Opening a shelved edition streams its text directly from the publisher, extracts safe plain text from detached XHTML (omitting scripts, styles, SVGs, and active markup), and typesets it directly into Shelf's real 3D Folio book viewer (`FolioBookView`) with turning pages and desk-lamp lighting. Each original file remains at its publisher.
- PDF publishers must support direct, credential-free HTTPS and CORS, exact HTTP 206 byte ranges, and verified file sizes. The PDF.js adapter (`src/publicReader.ts`) requests 256 KiB ranges on demand, rejects redirects and full-body fallbacks, and loads directly into Shelf's real 3D Folio book viewer (`FolioBookView`). No persistent book cache, import, or upload is involved.
- Review each edition separately, including the original title page, attribution, exclusions, and license link. [OpenStax terms](https://help.openstax.org/s/article/Openstax-textbook-licensing-and-customization?language=en_US) require attribution. Keep all publisher notices intact.
- Run `node scripts/check-classics.mjs` for a network audit of source samples, OPF rights and chapter paths, CORS, PDF signatures, sizes, and end markers. Run `npm test` and `node --test tests/classics.browser.mjs` with Chromium to verify the walkable 3D room, shelf layout, direct-source streaming, and zero private API requests.

## Equal ownership schema & Neon rollout status

Migration `0034_single_owner` enforces one active owner per private database space, and Drive and transfer logic rely on it. Do not drop that index, promote guests, or repurpose a private space.

Migration `0035_public_library` (`db/migrations/0035_public_library.{up,down}.sql`), `scripts/provision-library.sql`, and `cmd/provision-library` implement an isolated `shelf.public_libraries` record with:

1. **Two genuine equal owners** (`Mostafa Mahmoud` and `Ahmed Hagag`) stored as an unordered canonical pair (`owner_a < owner_b`) with `shelf.public_library_owners` view and `shelf.set_library_visibility` function—no primary owner, no member rows, no seat consumption, and private-by-default visibility.
2. **Disposable Postgres verification:** Verified via `go test ./cmd/provision-library` and migration `up -> down -> up` checks in CI.
3. **Production Neon rollout status:** Production Neon has **not** been mutated by this PR. When authorized to roll out `0035_public_library` on production Neon, confirm the project/branch with the operator, run the migration, dry-run `cmd/provision-library` with verified profile IDs for Mostafa Mahmoud and Ahmed Hagag, confirm idempotency and equal grants, and only then pass `-apply` and publish visibility.
