# Shelf Live 3D Library — Architecture & Operations Guide

Shelf's space workspace renders an interactive, live 3D reading room derived directly from the Blender library master (`art/library/out/final/library.blend`) and the shared reader character (`art/reader/reader.glb`). Real shelves are populated strictly from the active space's authorized catalog, and online members appear in real time wearing their own flat 2D profile image (or initials fallback).

---

## 1. Rebuilding the 3D Assets

Source artwork is preserved unmodified under `art/`:
- `art/library/out/final/library.blend` — Master room scene (not bundled for production; excluded via `.vercelignore`).
- `art/reader/reader.blend` & `art/reader/reader.glb` — Shared `ShelfReader` character rig & animations.

### Rebuild optimized web room, manifest, and clean empty-room poster

Run from the repository root with Blender 5.3+, uv and Node.js. Bake the floor on the uncompressed export. Meshopt runs last so the interactive node names and hierarchy survive.

```bash
blender -b --factory-startup -P art/library/web/export_web_library.py
uv run art/library/web/bake_floor.py
npx --yes @gltf-transform/cli@4.5.1 meshopt public/library/room.glb public/library/room.next.glb --level high
npx --yes @gltf-transform/cli@4.5.1 validate public/library/room.next.glb
mv public/library/room.next.glb public/library/room.glb
```

The Blender poster uses offline Cycles lighting. The browser uses real-time physically based materials, a baked floor map, a cached shadow pass and three nearby lamps. This keeps movable objects interactive and avoids tracing indirect illumination every frame. The room only displays books in the shared catalog.

The build produces these files.
- `public/library/room.glb` — Optimized glTF 2.0 room mesh (all 3,328 decorative shelf books stripped; materials converted to glTF Principled BSDF with compact procedural wood/leather textures and baked rug/portrait adjustments; movable Windsor chairs, conflicting desk props, and upper gallery rail preserved as named nodes; 5.90 MB before HTTP compression).
- `public/library/floor-light.webp` holds soft shadows from static furniture. The runtime updates the shadow map when the room changes and uses moving contact shadows for readers.
- `public/library/manifest.json` — Typed room spatial manifest (schema v1).
- `public/library/poster.webp` — Clean empty-room Cycles fallback/loading poster (zero fake shelf books).
- `public/library/reader.glb` — Runtime copy of `art/reader/reader.glb` (~110 KiB gzipped).
- `art/library/web/export-report.json` — Pre-compression export audit (byte sizes, draw calls, triangle counts, stripped decorative book count, seat/stand validation).

### Rebuild the shared character model (if ever adjusted)

```bash
blender -b --factory-startup -P art/reader/build.py
cp art/reader/reader.glb public/library/reader.glb
```

Animation frame ranges authored in `art/reader/build.py` (30 FPS):
- `0..45`: Standing browse rest (`0`) -> reach (`24`) -> standing rest (`45`).
- `60..105`: Seated reading with `OpenBook` (`60`) -> gentle look down (`84`) -> seated rest (`105`). Runtime clamps seated playback strictly to `[60, 104.5]` so it never wraps to frame `0`.

---

## 2. Manifest Schema (`public/library/manifest.json`)

Validated at runtime by `src/features/library/manifest.ts` (`schema_version: 1`, coordinate system: `gltf_y_up`, right-handed Y-up converted once from Blender Z-up via `(x, y, z) -> (x, z, -y)`):

- `assets`: Paths to `room_glb`, `reader_glb`, `poster`, plus byte-size metadata.
- `bays` (20 bays, 100 usable rows, nominal capacity **1,780 books**):
  - `fill_order`: Lower rear bays (`rear_bay_1..6`), lower west bays (`west_bay_1..2`), upper rear gallery (`upper_rear_bay_1..6`), upper east gallery (`upper_east_bay_1..6`).
  - Each row carries exact `start`, `end`, `front_normal`, `run_dir`, `usable_width`, `usable_depth`, `clear_height`, `base_elevation`, and `nominal_capacity`.
  - `obstructed_by_rail`: Flags upper gallery bays so the camera controller temporarily hides the foreground gallery rail during close bay inspection.
- `rejected_spans` (17 spans): Explicitly excludes non-catalog props (desk book stacks, lectern books, vitrine curios, portraits) from catalog placement.
- `seats` (20 unique seats):
  - 16 Windsor desk chairs (`R1..R8`, `chair_L`/`chair_R`) with `rest_position`, `occupied_chair_position` (pulled back `0.19 m`), `position`, `facing_yaw`, `facing_dir`, `floor_y`, `seat_surface_y`, `knee_clearance`, `book_hold_point`, and `conflicting_props` (decorative desk items temporarily hidden while that chair is occupied).
  - 4 leather wingbacks (`H1..H4`) with `hip_lift_y` so feet remain grounded on the floor/rug.
- `stands` (20 unique standing anchors): Spread across lower north, west wall, and upper gallery bays, validated at export time for `>= 0.90 m` pairwise spacing.
- `cameras`: Authored `home` (`W`), `detail` (`D`), `eye_level` (`P`), and quick viewpoints (`Home`, `Stacks`, `Gallery`, `Desks`, `Lounge`) plus room pan bounds.
- `interactives`: Pick volumes for the Globe (opens space switcher), Lecterns (opens Find/Search), and Lit Reading Desks (opens Study Timer).

---

## 3. Member capacity and seats

Each space has **28 current members at most**, including its owner. The raw export contributes 16 desk seats and four lounge chairs. `withGallery` adds eight chairs and eight stands at runtime. Member slots and seat IDs both span 0–27. Migration `0022_gallery_capacity` widens the slot constraint and updates the assignment function. Existing assignments remain stable. If a legacy space exceeds capacity, members without slots can still use People and Find.
- **Concurrency-safe invite acceptance (`internal/invites/invites.go`)**:
  - Runs inside `WithSpaceLock` (`SELECT ... FOR UPDATE` on `shelf.spaces`).
  - Counts active members (`left_at IS NULL`); if `>= 28`, returns `409 Conflict` with error code `space_full`, without consuming invite uses, bumping revision, or writing activity events.
  - Current active members retrying an invite remain idempotent (`200 OK`); former members (`left_at IS NOT NULL`) cannot bypass a full space.
  - Migration `0019_room_slot_reassignment` fills vacant slots in legacy spaces, then reassigns seats on departure, removal, transfer with departure, or account deletion. Members waiting longest get priority, with user ID breaking ties. Existing seats stay fixed.
- **Seat ordering (`src/features/library/readerManager.ts`)**:
  - Explicit choices take priority. The renderer resolves simultaneous claims in member slot order and gives remaining readers a free seat. The membership slot still defines the default stand.

---

## 4. Live Room Presence & Privacy

Implemented in `internal/presence/presence.go` and `src/features/library/useRoomPresence.ts`:

- **Endpoints** allow 180 requests per minute per authenticated member in each space. A separate limit of 6,000 requests per minute applies to each IP address.
  - `GET /api/v1/spaces/{spaceId}/presence`
  - `PUT /api/v1/spaces/{spaceId}/presence/{sessionId}` (`{ state: "browsing" | "reading", seq: <int64> }`)
  - `DELETE /api/v1/spaces/{spaceId}/presence/{sessionId}`
- **Timing & Lifecycle**:
  - Lease TTL: **45 seconds** (`expires_at`).
  - Client heartbeat: every **15 seconds** while visible, plus immediate `PUT` on join and on `browsing <-> reading` state changes.
  - Roster polling: every **1.65 seconds** (with jitter) while visible.
  - Hidden tab / `pagehide` / unmount: immediately pauses polling and sends best-effort `DELETE` (via `fetch(..., { keepalive: true })`) so departed members disappear promptly.
  - Each return to visibility starts a fresh session ID. The server retains an expired marker for at least two minutes after release to ignore delayed requests, even when the first heartbeat arrives after release.
  - Multi-tab aggregation: up to 8 concurrent `session_id` leases per `(space_id, user_id)`; if any live session is `"reading"`, the member's effective state is `"reading"`.
  - Monotonic `seq` prevents out-of-order network responses from reverting a newer state.
  - `membership_joined_at` binds leases to the active membership period so removed/rejoined members never inherit stale leases.
- **Privacy & Isolation**:
  - Each response contains user ID, state, slot and optionally a room pose and the latest visible chat bubble. A pose is floor x/z, yaw, zone and an optional seat number. Movement updates coalesce over 850 ms.
  - Chat accepts one plain-text message of up to 160 characters per member per three seconds. Bubbles are visible for ten seconds while browsing. A subsequent heartbeat clears expired text, and release clears text immediately. The API omits session IDs, book details, pages, annotations and study logs.
  - Presence writes never bump `shelf.spaces.revision` or invalidate catalog ETags.
- **Reading Triggers**:
  - Automatic `"reading"` when the private PDF reader (`PrivatePdfReaderModal`) is loaded and active (`!loading && !error`), returning to `"browsing"` on close, error, or unmount.
  - Optional manual `"Read here"` / `"End reading"` toggle in Book Detail (`SelectedBook`) and the People sheet (`LiveLibraryView`) for physical or external books, without modifying reading progress.

---

### Exploring and reading

Use WASD, arrows or a floor click to walk. Approach either spiral facing the stairs and hold W or Up to climb. Release to stop or use S or Down to reverse. The stair button still routes automatically. A normalized stair height lets friends follow the climb. Shelf markers open the indicated bay. A chair marker routes to the chair and seats the player if it is still free. Movement cancels a pending chair selection. The nearby action defaults to E. Change it under More → Interact key.

In a focused bay, Left and Right select books. Up and Down move between rows, including empty ones. Enter or Space opens the selected volume. Add volume uses the focused bay and any selected row. Layout version 2 distributes books across rows in eye-level order. Apply migration `0021_book_placement` before deploying the API.

Selecting a book in a ready 3D room puts it in your hands. Sit at any desk, wingback or gallery chair to open the book. The private reader borrows the local WebGL renderer and draws over a single frame from your seat. Other clients render only the shared avatar and generic book. The library guide opens on first visit for each account in browser storage. Replay it from More, where book and walking sounds have separate controls. Its progress controls and PDF reader share the existing SelectedBook state and permissions. Stand up returns to the library. Book details is the explicit route to the full page. The no-WebGL catalog still opens that page directly.

The GLBs contain embedded images. Three.js uses fetch on blob URLs to decode those images. Preserve `blob:` in the deployed `connect-src` directive as well as `img-src`.

## 5. Fallback, Accessibility, and Catalog Integrity

- **Zero Fake Books**: Every spine in the 3D room is built from the authorized `getShelfSnapshot` catalog via `buildLibraryCatalogLayout` (`src/features/library/layout.ts`). Empty spaces show empty shelves and a clear `"Add first book"` prompt.
- Catalogs above 1,780 volumes use numbered room sections. Find searches every section.
- Each space opens in the 3D library. If WebGL or room assets fail, the room poster stays visible. Choose **Retry library** to reload the scene or **Browse catalog** to open Find and access books without WebGL.
- **Keyboard & Screen Readers**: Includes a `"Skip 3D room to catalog search"` link, semantic `<h1>` space heading, accessible Find/Bay/People/More sheets, and full preservation of existing shortcuts (`/` search, `?` shortcuts, `Escape` close).

---

## 6. Migration order and rollback

Apply migrations through `0022_gallery_capacity` before deploying the new API. Roll back in reverse order. Reverting `0019` removes the reassignment triggers and functions and leaves assigned slots in place.

The original migration files are listed below.
- Up: `db/migrations/0018_live_library_presence.up.sql`
- Down: `db/migrations/0018_live_library_presence.down.sql` (drops `shelf.presence_leases`, drops `shelf_members_active_room_slot_idx`, and drops `shelf.members.room_slot`).

Rolling back `0018` preserves all existing spaces, members, books, reading progress, PDFs, notes, reviews, and activity history without data loss.

---

## 7. Safely Adjusting the Room in the Future

1. Edit a working copy of `art/library/out/final/library.blend` (keep the master backed up and never commit raw `.blend` assets to deployed bundles — `.vercelignore` excludes `/art/`).
2. Keep named chair (`R*.chair_L`, `R*.chair_R`), wingback (`H1..H4`), conflicting desk prop, and upper gallery rail (`GalleryRail_*`) naming conventions intact so `export_web_library.py` can measure them accurately.
3. Re-run the entire section 1 asset pipeline and inspect `art/library/web/export-report.json` to confirm:
   - `gzip_bytes` stays under 8 MiB,
   - `stripped_decorative_books` removes all shelf placeholders,
   - all 20 seats and 20 stands pass clearance and `>= 0.90 m` spacing checks.
4. Run `npm test && npm run build && go test -race -p 1 ./...` and visually inspect screenshots across Empty, Small (2 books), Full (28 online), and Mobile (`390×844`) views.
