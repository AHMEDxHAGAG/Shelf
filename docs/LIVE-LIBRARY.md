# Shelf Live 3D Library — Architecture & Operations Guide

Shelf's space workspace renders an interactive, live 3D reading room derived directly from the Blender library master (`art/library/out/final/library.blend`) and the shared reader character (`art/reader/reader.glb`). Real shelves are populated strictly from the active space's authorized catalog, and online members appear in real time wearing their own flat 2D profile image (or initials fallback).

---

## 1. Rebuilding the 3D Assets

The Winter Garden layout lives in `src/features/library/garden.json`. Blender and player navigation share the stair dimensions, gallery tables, seating groups, planters and shelf offset. The generator in `art/library/web/winter_garden.py` rebuilds the room from the preserved master. It saves a packed editable copy to `art/library/out/winter-garden.blend` before web batching. Save hand edits separately since exports replace this copy.

- `art/library/out/final/library.blend` — Master room scene (not bundled for production; excluded via `.vercelignore`).
- `art/reader/reader.blend` & `art/reader/reader.glb` — Shared `ShelfReader` character rig & animations.

### Rebuild optimized web room, manifest, and clean empty-room poster

Run from the repository root with Blender 5.3+, uv and Node.js. Bake the floor on the uncompressed export. Meshopt runs last so the interactive node names and hierarchy survive.

```bash
blender -b --factory-startup --python-exit-code 1 -P art/library/web/export_web_library.py
uv run art/library/web/bake_floor.py
npx --yes @gltf-transform/cli@4.5.1 meshopt public/library/room.glb public/library/room.next.glb --level high
npx --yes @gltf-transform/cli@4.5.1 validate public/library/room.next.glb
mv public/library/room.next.glb public/library/room.glb
```

The Blender poster uses offline Cycles lighting. The browser uses real-time physically based materials, a baked floor map, a cached shadow pass and three nearby lamps. This keeps movable objects interactive and avoids tracing indirect illumination every frame. The room only displays books in the shared catalog.

Shelf covers load on the visible floor when their front faces enter the camera view. Distant public covers can request `?size=shelf` from the allowlisted cover endpoint. The service downsizes eligible large JPEGs to a maximum of 320 pixels on the longest side. The client requests original artwork before the preview fills 144 projected pixels or when the book is selected. It keeps the previous texture until the replacement arrives. The reader and carried book use original sources. Book pulls upload the changed instance matrices only.

The build produces these files.
- `public/library/room.glb` contains the optimized Winter Garden, including the movable Windsor chairs and desk props. The shipped file is about 5.44 MB before HTTP compression. After Meshopt, the embedded JPEGs were entropy-optimized with jpegtran, keeping all decoded pixels and mesh buffers intact.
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

- `assets` holds paths to the room, reader and fallback poster.
- The 20 bays have 100 rows with nominal capacity for 1,780 books. The eight rear bays and four west bays are downstairs. The eight original `upper_r1_bay_*` IDs now refer to the single upper wall run. Moving these bays preserves book addresses. The railing is across the room and stays visible.
- The 36 seats include 16 desk chairs and eight wingbacks downstairs, plus eight desk chairs and four wingbacks upstairs. Chair transforms, facing, seat heights and book positions come from the Blender export.
- The 36 stands include 20 shelf anchors and 16 promenade positions. The exporter checks same-floor spacing of at least 0.90 m.
- `cameras`: Authored `home` (`W`), `detail` (`D`), `eye_level` (`P`), and quick viewpoints (`Home`, `Stacks`, `Gallery`, `Desks`, `Lounge`) plus room pan bounds.
- `interactives`: Pick volumes for the Globe (opens space switcher), Lecterns (opens Find/Search), and Lit Reading Desks (opens Study Timer).

---

## 3. Member capacity and seats

A space can have **500 members**. Public joins and invitations share the same admission check under the space lock. Joining never reserves a chair. Leaving the room keeps your membership.

The server assigns a live slot from 0 to 35 when a member starts sending presence updates. Concurrent tabs share the same slot. A transaction lock serializes allocation across servers. Released and expired leases free the slot. The legacy member slot is only a preference. A full room returns `409 space_full` and the client retries. Physical seats, including sofa cushions, are chosen separately.

Public previews use a local room with no presence session. The public API returns space metadata, aggregate counts and open edition IDs. Private uploads and live room data still require membership. Switching to private removes discovery and closes public admission without evicting members.

Open editions use an allowlist in `public/classics.json`. Run `node scripts/check-classics.mjs` to check sources and `node scripts/open-catalog.mjs` to regenerate the embedded metadata after changes. Maintain existing source identifiers for saved progress. Books stream from the linked hosts and retain edition-specific licensing information.

---

## Study controls

Start, pause and resume a study session from the room or an open book. Select the clock to finish, return to the linked book, review goals and streaks, or open the leaderboard. A focus preset gives a break reminder and keeps the timer running until you pause or finish. The daily target is local to this account on this device. The daily and weekly totals use up to 100 recent completed sessions. Sharing study time is opt-in. The count of nearby readers uses only existing visible room presence.

## 4. Live Room Presence & Privacy

Implemented in `internal/presence/presence.go` and `src/features/library/useRoomPresence.ts`:

- **Endpoints** allow 360 requests per minute per authenticated member in each space. A separate limit of 6,000 requests per minute applies to each IP address.
  - `GET /api/v1/spaces/{spaceId}/presence`
  - `PUT /api/v1/spaces/{spaceId}/presence/{sessionId}` (`{ state: "browsing" | "reading", seq: <int64> }`)
  - `DELETE /api/v1/spaces/{spaceId}/presence/{sessionId}`
- **Timing & Lifecycle**:
  - Lease TTL: **45 seconds** (`expires_at`).
  - The client renews the lease **15 seconds** after a publish and sends an immediate `PUT` on join and on reading state changes.
  - Roster polls normally wait **1.65–2 seconds** after a response. After three quiet snapshots showing only the current member, the delay rises to **3–3.35 seconds**. Room activity and voice signaling restore normal polling. Each authorized snapshot batches radio, roster and viewer-specific handoff reads into one database round trip.
  - Hidden tabs keep the heartbeat and pause roster reads unless voice signaling is active. Returning to the tab refreshes presence immediately. On `pagehide` or unmount, the client releases the lease with a best-effort `DELETE`.
  - The visible shared whiteboard checks its revision every **1.4 seconds**. Four unchanged responses extend the delay to **5 seconds**. Edits and focus restore the faster interval.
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

Use WASD, the arrow keys or a floor click to walk. On touchscreens, drag the joystick to move relative to the camera. Push farther to walk faster and release to stop. Approach either flight facing the steps and move forward to climb. Release to stop or move backward to reverse. The stair button still routes automatically. A normalized stair height lets friends follow the climb. Shelf markers open the indicated bay. A chair marker routes to the chair and seats the player if it is still free. Movement cancels a pending chair selection. The nearby action defaults to E. Change it under More → Interact key.

Drag or swipe with two fingers on a trackpad to look around. Press V to switch between first and third person. The mouse wheel and pinch gestures zoom in third person. Browsers report both wheel and trackpad input as wheel events. Shelf treats continuous pixel deltas as swipes and typical wheel steps as zoom.

On your first visit, choose a graphics level for your account on this device. Change it in **Account settings → Graphics** or **More → Graphics** in the room.

- **Low** limits resolution, shadows and lamps to reduce GPU use.
- **Medium** matches the previous High setting. Both Low and Medium adapt the reader resolution during movement.
- **High** adds softer shadows, more pools of lamplight and relief on wood and leather. It keeps the reading resolution while turning pages and drawing, within device and canvas limits.

If the renderer stops or the WebGL context fails to recover within eight seconds, choose **Retry library** or **Browse catalog**. Retrying a failed scene uses Low graphics for the current visit and leaves the saved graphics preference intact.

In a focused bay, Left and Right select books. Up and Down move between rows, including empty ones. Enter or Space opens the selected volume. Add volume uses the focused bay and any selected row. Layout version 2 distributes books across rows in eye-level order. Editors can choose **Move** beside a book, then choose its bay, row and position within the current stack section. A full row accepts reordering only. Saving writes the section order in one transaction against the current shelf revision. Other members see the new order on their next shelf refresh.

**Label a shelf.** In a member space, editors can open **Shelves → Label shelf** and select a whole bay or the current row. Enter a custom name or select a collection. Leave the text blank to follow the collection name. **Auto-shelve by collection** fills labelled rows first, then labelled bays. Manual placements take precedence. Overflow returns to ordinary shelf order. Members can jump to labels from **Find** and **Shelves**. Deleting a collection removes its bound plaques. Apply migration `0039_shelf_labels` before enabling this feature.

**Pick a book from a seat.** Choose **Select a book** to search by title or author. Press Enter on a single match or tap a cover. Escape dismisses the picker and returns to the seat prompt. **Find** and **Shelves** let you browse rows from the chair, including **Locate on shelf**. Choosing **Switch book** in the reader keeps your chair. To leave, use **Stand up** or choose **Shelf** in book details to return to the book’s row.

**[Issue #217](https://github.com/AHMEDxHAGAG/Shelf/issues/217) audit, 27 December 2026.** On the live v0.9.2 release, sitting empty-handed and choosing **Select a book** moved the reader to North Stacks · Bay 1. The action called `standUp()` and focused the first occupied bay, which repositioned the player at the shelf. The room code on `stage` at `6ea9875` matched that release. Its only changes were in the cover downloader and tests. To check for a regression, try both the picker and **Find → Locate on shelf**, then switch books. The reader should stay in the same chair throughout.

Clicking a spine from the aisle opens the matching bay and row. Selecting a book inside that open shelf puts it in your hands. Sit at any desk, wingback or gallery chair to open the book. The private reader borrows the local WebGL renderer and draws over a single frame from your seat. Others can see the cover of a carried book and its title in People. Sitting empty-handed allows a public study status of up to 80 characters. The eye button hides book details while keeping your seat. The library guide opens on first visit for each account in browser storage. Replay it from More, where book and walking sounds have separate controls. Its progress controls and PDF reader share the existing SelectedBook state and permissions. Stand up returns to the library. Book details is the explicit route to the full page. The no-WebGL catalog still opens that page directly.

The GLBs contain embedded images. Three.js uses fetch on blob URLs to decode those images. Preserve `blob:` in the deployed `connect-src` directive as well as `img-src`.

## 5. Fallback, Accessibility, and Catalog Integrity

- **Zero Fake Books**: Every spine in the 3D room is built from the authorized `getShelfSnapshot` catalog via `buildLibraryCatalogLayout` (`src/features/library/layout.ts`). Empty spaces show empty shelves and a clear `"Add first book"` prompt.
- Catalogs above 1,780 volumes use numbered room sections. Find searches every section.
- Each space opens in the 3D library. If WebGL or room assets fail, the room poster stays visible. Choose **Retry library** to reload the scene or **Browse catalog** to open Find and access books without WebGL.
- **Keyboard & Screen Readers**: Includes a `"Skip 3D room to catalog search"` link, semantic `<h1>` space heading, accessible Find/Bay/People/More sheets, and full preservation of existing shortcuts (`/` search, `?` shortcuts, `Escape` close).

---

## 6. Migration order and rollback

Apply migrations through `0035_community` before deploying the new API. Roll back in reverse order. Reverting `0019` removes the reassignment triggers and functions and leaves assigned slots in place.

The original migration files are listed below.
- Up: `db/migrations/0018_live_library_presence.up.sql`
- Down: `db/migrations/0018_live_library_presence.down.sql` (drops `shelf.presence_leases`, drops `shelf_members_active_room_slot_idx`, and drops `shelf.members.room_slot`).

Rolling back `0018` preserves all existing spaces, members, books, reading progress, PDFs, notes, reviews, and activity history without data loss.

---

## 7. Safely Adjusting the Room in the Future

1. Edit the shared floor plan and `winter_garden.py` (keep the master backed up and never commit raw `.blend` assets to deployed bundles — `.vercelignore` excludes `/art/`).
2. Keep named chair (`R*.chair_L`, `R*.chair_R`), wingback (`H1..H4`), conflicting desk prop, and upper gallery rail (`GalleryRail_*`) naming conventions intact so `export_web_library.py` can measure them accurately.
3. Re-run the entire section 1 asset pipeline and inspect `art/library/web/export-report.json` to confirm:
   - `gzip_bytes` stays under 8 MiB,
   - `stripped_decorative_books` removes all shelf placeholders,
   - all 36 seats and 36 stands pass clearance checks.
4. Run `npm test && npm run build && go test -race -p 1 ./...` and visually inspect screenshots across Empty, Small (2 books), Full (36 online), and Mobile (`390×844`) views.

### Avatar video and room audio

The camera button next to the mic shares live video with room participants. The reader has the same control under **Room audio**. Both camera and microphone start off, and each works independently. Turning the camera off restores the existing portrait. Leaving voice, losing access or closing the page stops capture. Reading and switching tabs keep the camera on.

WebRTC carries video on a separate track alongside voice and radio. The presence API carries only a camera flag and connection descriptions. Video goes directly to peers, so upload bandwidth grows with the audience. For a small face circle, Shelf requests 320 × 320 at 12 frames per second and center-crops the image on each viewer’s device. Self-hosted sites need HTTPS and a permissions policy that allows camera access for the app origin.

Members join voice automatically with their mic muted. Choose Leave voice in People to opt out until selecting Join voice in the header. The choice is saved per member and space on this browser. Microphone capture starts only on unmute, and muting stops the local track. Opening a book or PDF keeps the voice session and microphone state. Switching tabs keeps a call active. Closing the page or losing access stops capture. New sessions always start muted. Individual mute, library mute, and radio volume are saved in the browser for each member and room. Library mute includes the radio. Voice uses direct WebRTC audio with STUN and no TURN relay, so some network configurations can prevent a connection. Peers may learn one another’s network addresses. The presence API delivers session descriptions only to the intended member for 25 seconds. It does not carry or store microphone audio.

When the same member has multiple tabs or devices active, presence still reports `"reading"` if any session is reading, while selecting one stable voice endpoint (active shared radio host, then unmuted mic, then active camera, then any voice-enabled session, tie-broken deterministically) so heartbeats and secondary reading tabs do not interrupt voice or shared radio. Recipient-scoped links are only served from that selected voice endpoint, voice-active tabs ignore link-stripped `BroadcastChannel` snapshots, and secondary voice tabs stand down cleanly without double playback. Failed negotiations and signaling batches back off with per-peer isolation, brief disconnections are given time to recover, and `NotAllowedError` autoplay blocks keep stations/broadcasts alive and re-arm gesture recovery until audio output is actually running.

The radio is on the globe table in the lounge. Nearby members can change the shared station. Each browser follows the server tuning time and plays the selected program from `public/library/radio`. A direct link plays privately. Choosing a file broadcasts a live loop to the entire space through a separate WebRTC track. The browser keeps the file locally and sends audio to each connected listener, so upload bandwidth grows with the audience. Listening requires a working peer connection and may require a tap to enable browser audio. Leaving voice chat stops microphone capture while the radio continues. Retuning, stopping the loop or leaving the room ends sharing.

### Personal music panel (openly licensed catalogs)

The **Music** sheet in the 3D library provides private personal listening that is completely separate from proximity voice, WebRTC tracks, presence signaling, and the shared globe radio. It never autoplays, never auto-advances, never broadcasts to other members, and stores only local volume/mute preferences per user in `localStorage` (`shelf.personalMusic.<uid>`). Playback continues while closing the panel or reading inside the room and stops cleanly on unmount or account change.

- **Verified no-key catalogs (client-side only, no backend proxy):**
  - Primary: **Openverse Audio** (`https://api.openverse.org/v1/audio/?category=music`), returning CC/Public Domain tracks (such as Jamendo MP3s) with explicit title, artist, source link, license link, duration, and optional thumbnails. Openverse anonymous search is limited to `10/day` per IP (HTTP `429` with `Retry-After`). Searches are cached in `sessionStorage` for 30 minutes and respect the `Retry-After` cooldown window.
  - Fallback: **Wikimedia Commons** (`https://commons.wikimedia.org/w/api.php?origin=*`). Checks JSON `error` payloads (such as `cirrussearch-too-busy-error`) so busy errors are never misreported as empty results, falling back to curated audio category browsing (`Category:Soundtracks`, `Category:Audio_files_of_piano_music`, `Category:Audio_files_of_classical_music_for_piano`, `Category:Audio_files_of_jazz_music`, `Category:Audio_files_of_music`) and filtering out non-audio and short spoken clips.
- **Trusted hosts and CSP:** No arbitrary URLs are proxied or fetched, and `vercel.json` CSP is unchanged (no YouTube embeds, scripts, or frames). Client-side allowlists restrict API requests to `api.openverse.org` and `commons.wikimedia.org`, audio playback to `prod-1.storage.jamendo.com` and `upload.wikimedia.org`, and thumbnails to `api.openverse.org` and `upload.wikimedia.org`.
- **External anime search:** Commercial anime openings, endings, and copyrighted OSTs are not in free open catalogs. The panel renders a clearly separated external link to `https://music.youtube.com/search?q=...` that opens in a new tab (`rel="noopener noreferrer"`).
- **Input isolation:** Focus inside the Music sheet (`data-sheet="music"`) and mini-player (`.library-music-mini`) is ignored by `RoomControls` avatar movement/interact keys and `useGlobalShortcuts`.

Add book offers automatic sizing plus Pocket, Standard, Large and Wide. Each edition fits one slot. Automatic sizing uses a landscape format for wide cover art.
