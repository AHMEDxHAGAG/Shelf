# Implementation prompt for Shelf’s live 3D library

You are the engineer and interaction designer implementing the new space experience in the existing Shelf repository. Work directly in this checkout. Read this entire brief, inspect the current code and artwork, then implement, run, inspect and refine the result. Deliver working changes across the app, assets and server. A design proposal alone is insufficient. Keep the existing application, accounts, spaces, catalog and permissions intact. Keep releases manual. Do not push, tag, deploy or modify production data.

## 1. What opening Shelf should feel like

Open a space and you are looking into its library. The room is the primary interface. A reader can recognize their friends at a table, spot the spines they added yesterday, open a book, and return to precisely the same corner. Use the already-built cutaway library with its stained-glass window on the left, two levels of walnut shelves, reading desks, green lamps, spiral staircase, patterned rugs, globe and leather lounge. Preserve the relationship between those landmarks as the user moves closer.

Here is the acceptance story. Reproduce it with real signed-in test accounts and real stored data.

1. Open a test space named Hagag with two books and three members. The library fills the space under a slim header. Exactly two catalog volumes occupy the first lit bay. Empty rows make room for the next book. A small location label tells me where the two books are. I can find either in one tap from search or focus the bay and choose its spine.
2. I see myself and a second online member. A third member is offline and has no character. Our bodies match exactly. Our own profile pictures fill the faces. I am standing by the stacks, reaching toward a spine. My friend is sitting in a real chair holding an open book.
3. I choose Add book, use the existing add flow and save. The new book gets a physical slot. A friend looking at this room sees it arrive without reloading. Nothing moves on their screen except the new volume and the count. My friend's camera stays where they left it.
4. I open a spine. The book comes forward, I recognize its actual cover and open Shelf’s existing detail experience. I choose Read here or open the reader. My friend now sees me seated in a different chair. My PDF, page, notes, study history and progress remain subject to their existing privacy rules.
5. I close the reading experience. My friend sees me back at a shelf, with my feet on the floor and an occasional curious reach. I close details and the same bay and book regain focus. I leave the space. My avatar disappears.
6. The twentieth current member can join. The twenty-first cannot, even when everybody is offline. The owner occupies one of the twenty memberships. Leaving or removal frees capacity. An open invitation alone does not reserve a spot.

Treat all six outcomes as required. A room background under the old dashboard, an independent demo route, hard-coded books, a roster of offline characters or a video of the room would fail this brief.

## 2. Start from these sources

Read the repository instructions in `AGENTS.md`. Inspect the working tree, including untracked artwork. Preserve other people's changes. Check these files before designing replacements.

| Source | What to use |
| --- | --- |
| `art/library/out/final/library.blend` | Editable, packed master. Open a copy in headless Blender. Keep the original intact. |
| `art/library/out/final/W.png`, `D.png`, `P.png` | Art direction for the wide room, detail and eye-level views. Compare browser stills against them. |
| `art/library/scene.json`, `build.py` and `lib/{shell,furniture,cameras,lighting,surfaces}.py` under that directory | Metres, camera targets, shelf spans, furniture, materials, source naming and rebuild logic. Read `blender-library/IMPLEMENTATION-PLAN.md` for reconstruction context. |
| `art/reader/reader.blend`, `reader.glb`, `build.py`, `preview.png` | One original Shelf reader, two pose ranges and a replaceable face. Use this asset and refine it where needed. The preview is a staging example. |
| `master-animated-shorts/SKILL.md` §7 and `references/acting/{ACTING,LOOK_MOTION}.md` inside that directory | Character proportions, silhouette, body acting and grounding only. No channel intake, voiceover, shorts workflow, camera choreography or video pipeline. Keep the skill and its examples out of the app and any published bundle. |
| `src/App.tsx` | Trace `AuthenticatedShelf`, `SpaceWorkspace`, current preference, panels, `selectBook`, `closeBook`, `afterBookMutation`, focus restoration, shortcuts and access loss. |
| `src/features/shelf/` | Inspect `Shelf3D.tsx`, `shelf3d.css`, `BookIndex.tsx`, `BookLaunchOverlay.tsx`, `types.ts`, `bookColor.ts`, `shelfQuery.ts`, `readingStatus.ts`, `continueReading.ts`. Preserve their useful behavior. |
| `src/router/useShelfRoute.ts`, `src/queries/{useShelfPolling,useSpaceMembers}.ts`, `src/api/client.ts` | Existing URLs, authorized snapshot, member directory, ETags, paging and cache lifecycle. |
| `src/features/{bookDetail,bookForm,pdfs,study,spaces,invites,members}/`, `src/ui/Avatar.tsx` | Existing reading flows, membership controls and identity fallbacks. |
| `internal/{app,books,spaces,policy,invites,auth,study,db}/`, `db/migrations/`, `docs/openapi.yaml` | Go routes, PostgreSQL transactions, identity, permissions, lifecycle, API contract and generated types. |

The checkout uses React, TypeScript, Vite and Three.js, with a Go API on Vercel and PostgreSQL. Reuse those tools. Keep the canvas behind a lazy module boundary. Keep auth, routing, data fetching and accessible controls in React. Use imperative scene updates for rendering. Avoid adding a second app shell, authentication system, physics engine or hosted realtime service. If an asset is absent in a fresh worktree, check the local artwork paths and source pipeline first. Never replace the master with a generic room or claim a missing reference matched.

## 3. Redesign the space page around the room

The old page has a large space heading, a resume strip, status pills, a filter toolbar, a wooden CSS shelf and a lot of unused paper below it. Replace that entire composition in Library mode. Changing only the final `<Shelf3D>` branch leaves most of the problem intact.

**Desktop.** Build a full-height layout using the available viewport below a compact navigation bar. Let the floor, desks, window and upper stacks share one uninterrupted view. Use the existing Shelf mark, space switcher, account, theme and sign-out affordances. Show the space name once. Fold the member count and presence into a button such as “2 online · 3/20 members”. Make the number of books visible near the catalog control. Keep a visible Library / Index switch, Find a book and a permission-aware Add book. Group secondary tools under clearly labelled actions. Use a small Resume control with the current cover and progress when available. Give it a quiet corner that clears the active bay. Keep navigation and essential actions available before 3D finishes loading.

**Visual language.** Keep Shelf’s serif titles, legible sans-serif controls and forest green identity. Pull parchment, dark walnut, burgundy and brass from the room. Use opaque, high-contrast surfaces where text crosses intricate scenery. Aim for the restraint of a small brass shelf label. Leave the middle of the room open. Avoid permanently floating names, bright outlines on every prop, huge cards, stacked toolbars, bouncing pins, animated camera drift and decorative game controls. Light and dark preferences should affect controls without washing out the library or making text hard to read.

**Mobile.** Fit the space switcher and member count in a compact top row. Provide thumb-accessible Find, Library overview, Add and More actions. Use a bottom sheet for search, book previews and people, with a clear way back and safe-area padding. Reframe the selected bay into the visible area above the sheet. On portrait screens begin at a useful distance with the first occupied bay visible and easy access to the whole room. Never shrink all twenty people and every spine into tiny tap targets. Avoid trapping page zoom or sheet scrolling in the canvas. Test narrow portrait, short landscape and virtual-keyboard layouts.

### Make room objects useful

| Place or action | Interaction | Existing destination or behavior |
| --- | --- | --- |
| Occupied bay or location label | Tap to face its rows, show readable titles, previous/next bay, return to room | Filtered catalog and book selection |
| Spine | Hover or keyboard focus raises it a few millimetres, gives a restrained brass edge and title/author. Tap in close view opens it. | Existing book route, launch, detail, chapters, discussions, reviews, editions, progress and PDF tools |
| Empty bay or brass plus beside the first free run | Add a volume if permitted. An empty collection gets one obvious invitation. | Existing search, ISBN, manual entry and import flows |
| Globe | Open the same space switcher as the header | Switch or create space |
| Lectern | Open catalog search and Index | Results, sorting, filters, tags, series and collections |
| Lit desk or lamp | Offer Study and Resume where relevant | Existing timer, leaderboard, privacy choices and continue-reading logic |
| Person or member count | Open a compact people sheet. Selecting a person locates their character if present. | Directory, permitted portfolio links, member management and invitations |
| More menu | Preserve activity, notifications, sound, keyboard help, manage, transfer, export, trash and settings | Existing authorized panels, including leave and delete flows |

Use small focus or hover hints and equivalent labelled DOM controls for each action. Furniture alone cannot be the only way to discover a feature. Do not assign actions to every prop. A click on furniture never starts a timer, changes progress or seats somebody without a reading action. Keep the original shortcuts, sound preference, ownership checks, capabilities and right-to-left text handling. Styling outside the space page can be adjusted for continuity. Avoid unrelated product rewrites.

### Camera, input and navigation contract

- Use the W orthographic camera as the home composition. Derive close views for each bay and reading area from their actual transforms. Use D and P as cues for density and eye height. Frame the scene inside the space left by interface controls. Avoid cropping the first occupied bay.
- Offer constrained pan and zoom with a clear Home button. Use authored viewpoints for stacks, gallery, desks and lounge. No free flight through walls. Keep the cutaway legible. When a rail or wall blocks a close view, move to the aisle or temporarily hide only the obstructing section, restoring it on exit. Occluded targets cannot be picked through objects.
- Separate tap from drag. Use pointer capture, a small movement threshold, cancel handling and touch-friendly targets. In overview pick bays before tiny spines. In close view prioritize the nearest visible book. Let users step between shelves and select from a synchronized DOM list. Make the focused book findable even when it occupies only a few pixels.
- Use short, interruptible eased moves. A user action always cancels an older camera destination. Under reduced motion, cut to the end pose, suppress book flight and use still character poses. Never let camera movement block navigation or an API mutation.
- Preserve `/spaces/{spaceId}`, `?book={id}` and the existing panel query conventions. Map saved `shelf.view = shelf` to Library and keep explicit Index choices. Preserve history Back, deep links, focus restoration, modal cancellation and the route semantics for deleted or unavailable books. Camera movements should not flood browser history.
- Project the selected volume's bounds to CSS pixels for `BookLaunchOrigin` if useful. Pass the real card, ink, cloth and foil. Use the existing origin-free launch when obscured, off screen or motion is reduced. Play one sound at most. Avoid stacking a canvas animation and the existing launch animation.
- Capture bay, selected ID, focus target, zoom, filters and results scroll when entering a book. After return, restore that context by ID. If a book disappeared, focus the nearest valid result or bay. Space changes must clear prior private state. A remote update must never steer my camera.

## 4. Turn the Blender room into a web asset

Build a reproducible export separate from the production render path. Suggested outputs are a headless script under `art/library/web/`, a versioned manifest and optimized GLBs/textures under `public/library/` or imported asset URLs. Document the command and any extra tools. A normal website build must work without Blender installed. Keep the large authoring files, intermediate bakes, reference images, sample sets and skill folder out of the served bundle.

1. Open a copy of the packed scene. Inventory evaluated objects, transforms, image dependencies and materials. Preserve the original scale, relative positions and art direction. The master is a Cycles render scene with thousands of objects. Measure its cost before choosing the browser representation.
2. Extract the shelf row endpoints, front normal, usable depth, clear height, base elevation and camera focus before flattening anything. Use `_build_bookcase_bay` in `shell.py` and its actual arguments. Each bay has five rows. Check `Stacks.west_bay_*`, `Stacks.rear_bay_*`, `Stacks.rear_east_ext` and `Stacks.upper_r*_bay_*`. Rear spines face Blender −Y and west spines +X. Validate obstructions, artwork, shelves near the stair and upper aisles. Exclude unusable spans explicitly.
3. Omit the decorative shelf bindings created by `_populate_shelf_books` from every catalog row, including distant geometry, baked color, occlusion and reflections. Inventory their names under `20_Stacks`, for example `Stacks.rear_bay_1_r0.b00`. Keep wooden boards, carved trim, paintings, manuscripts and clearly decorative objects on tables. No fake full shelves behind live books. Check a zero-book render for ghost shadows or painted spines.
4. Capture the 16 Windsor roots `R1.chair_L`, `R1.chair_R` through `R8.chair_R` and the four wingbacks `H1` through `H4`. Resolve parent transforms, including desk jitter. Author a sitting location, facing direction, floor, seat surface, knee clearance and book hold point for each. Count neither the sofa nor stools. Pull tucked chairs back enough for bodies and books. Preserve movable chairs separately if necessary.
5. Author **20 distinct standing positions** near accessible shelf faces. Include the gallery if needed. Provide standing orientation, resting hand and reach targets, floor height and a clear route or transition. Keep spacing for the full head width. Avoid the spiral void, steps, desk legs, railings, sconces and frames. Check worst cases of twenty browsing, twenty seated, and mixed groups.
6. Export these data with stable IDs, schema version, units, bounds, camera presets and interactive object volumes. Apply the coordinate conversion once to both geometry and metadata. For the usual Blender Z-up to glTF Y-up conversion, a position becomes `(x,z,-y)`. Verify with the stained-glass centre, stair, R1 and H4 in the browser. Do not apply a second conversion to transforms already exported in glTF coordinates.
7. Evaluate modifiers, remove hidden construction/review geometry, instance repeated pieces and batch static materials by area. Preserve readable books, distinct wood, warm sconces, rug patterns, stained glass, leather and visible contact shadows. Bake static illumination where appropriate, keep subtle dynamic lighting for readers and books and avoid double lighting. Check glass sorting, sRGB color textures, linear data textures, face brightness and exposure under the actual renderer.
8. Create a debug switch available only in development for bay IDs, slot bounds, normals, camera targets, seat/stand IDs and pick volumes. Fail the export for duplicate IDs, missing anchors, invalid bounds or any chair count other than 20. Export a report of usable slots and rejected spans. Check the final production build has no private data or runtime dependency on a local filesystem path.

The room must have actual 3D depth, occlusion and selectable objects. A lightweight empty-room poster is fine during loading or on unsupported devices. The full master renders contain decorative books and cannot stand in for a live catalog.

## 5. Fill the shelves from real space data

Create a small layout module with deterministic, testable inputs. Give it the complete authorized catalog, row manifest and a layout version. Return a mapping in both directions between book IDs and physical addresses. Keep the visible query results separate from physical placement.

- The existing `getShelfSnapshot` follows cursors with a ten-page guard and can combine pages at a revision change. Inspect that path. Never treat an incomplete or mixed-revision snapshot as a settled room. Keep the last good view until a coherent result arrives. Fetch further pages safely, detect repeated cursors, retry a changed revision with a bound, and surface partial/error state with retry if needed. Preserve authorization, cancellation, conditional requests and the existing invalidation path. Never publish a partial result as the new cache baseline.
- Use one shelved copy per active `Card.id` scoped to this space. Editions and multiple people reading the same book do not multiply it. Exclude trash. The current shelf endpoint orders by creation time and ID. Use its canonical order before local sorting. Fill a well-lit, accessible lower bay first, starting near eye level. Place the first two volumes together in the first visible row. Continue along that row, through the other rows, then adjacent bays, west and upper stacks. Document the exact order in the manifest.
- Prefer a fixed slot pitch, for example 50 mm with a small gap, bounded variation in binding thickness and height, and explicit margins at the uprights. Compute capacity from measured spans. Clamp every height and depth to the row. Exclude blocked intervals. Define the spine plane, bottom alignment and center per slot. Give every visible instance a stable lookup back to its card. Avoid z-fighting and floating boards.
- Appending a card must leave all previous positions unchanged. Edits, cover changes, progress, online state and personal filters never rearrange shelves. A simple first release may compact subsequent addresses after a deletion or restore using the same canonical ordering on all clients. Keep the camera anchored by book ID, and test this behavior across clients. Use durable server-side assignments if stronger persistence is needed. Never allocate slots independently from local arrival order.
- If all usable rows fill up, support numbered stack sections using the same room geometry with explicit section navigation. Each ID has exactly one logical address, including section. Search and deep links switch to the correct section. Show total and current range. No silent truncation, duplicate spines or new catalog limits.
- Use the existing cover logic and `bookColor.ts` for fallback cloth, ink and foil. Render an actual spine with a subtle seam, bands and legible title in close view. Show the real cover on selection. Handle absent or failed images and very long, multilingual and RTL labels. Far away, batch bindings and use color and shape. Load high-resolution covers and text only near the camera. Avoid one large texture, network fetch or draw call per book.
- Keep `filterAndSortBooks`, existing status semantics, no-chapters, reader, tag, collection, series, text search and sort behavior. In Library mode use results to gently mark matching books and dim the rest. Sorting orders the results sheet. Selecting a result locates it and offers Open. A direct Open action should still work without camera travel. An explicit Index gives full list parity. Distinguish “No books yet” from “No matches” and offer Clear filters.
- The existing `SpaceWorkspace` has a `hidden={!browsing}` wrapper and branches on `books.length`. Refactor those boundaries. Render the room for empty and filtered-empty spaces. Keep the scene controller alive through panels where useful. Pause GPU work when fully covered. Never derive room membership from canvas visibility.
- Keep `afterBookMutation`, detail invalidation and existing success/error behavior coordinated with the room. Add only after a successful save, highlight locally on return if details open immediately, reconcile other clients via the existing poll, and remove/reinstate bindings on trash/restore. An unsuccessful mutation cannot create a ghost. Bulk import should update in batches without replaying hundreds of animations.

## 6. One 3D reader with each person's own 2D face

Use the supplied Shelf reader as the single shared model. It has a softly squared ivory head, dark inset rim, green beret and cardigan, brass pin, saffron collar, curved sleeves, small dark mittens and planted shoes. Keep the silhouette and costume consistent across people. The head is about two fifths of standing height. The visual distinction between people is their own profile picture. Avoid random outfits, generated human likenesses or a separate mesh export for every account.

### Asset contract

| Item | How to use it |
| --- | --- |
| `art/reader/reader.glb` | Load once. Clone the hierarchy per online user, share immutable geometry and common materials, give each copy its own pose and face material. |
| `ShelfReader` | Place its parent at the corresponding anchor. In the authored Blender file the reader faces −Y. In the GLB it faces +Z. Keep the parent responsible for world position and heading. |
| `Head` → `Face` / `ProfileFace` | Replace the UV-mapped front panel's entire image. Keep the shell, beret and rim. A fox is included for asset inspection only. Replace it before the first visible frame, even while a real photo loads. |
| `Scene` animation | 30 fps, 105-frame endpoint, 3.5 s duration. Standing rest at frame 0, reach at 24, back at rest by 45. Seated with `OpenBook` at 60, small downward head movement at 84, return by 105. Use the two ranges independently. |
| `art/reader/build.py` | Rebuild with `blender -b --factory-startup --python-exit-code 1 -P art/reader/build.py`. The two-person preview uses library furniture after export. Only the reader goes into the GLB. |

The source has animated transforms and limb morph targets. Sample seconds as frame divided by 30. Hold frame 0 or 60 between accents. Play frames 0–45 for an occasional shelf reach or 60–105 for a glance down at the book. Clamp the end of each range so the last reading frame never wraps to standing. Frames 46–59 switch pose families and are unsuitable as a walk between locations. Avoid looping the complete clip. Keep the clip binding relative to each clone and preserve morph weights through optimization.

### Face pipeline

1. Look up `membersById[userId].profile.avatar_url` and `display_name` using the existing authorized directory. Use the current profile for self where appropriate. Never accept another user's chosen face URL from a presence packet.
2. Render a square center crop with aspect ratio preserved, matching the familiar profile image. Put it on the existing flat front UVs, correctly oriented, in sRGB. Verify alignment with an asymmetric test picture. Keep it legible under the lamps. Leave the sides and back of the head solid. The panel stays attached when the head tilts. No floating photo above the character, stretching around a sphere or extra eyes painted over a photo.
3. Start with the existing `getInitials` convention and a stable contrasting avatar color. For missing, delayed, expired or unreadable images, keep that fallback. Use Shelf's existing trusted avatar path and image access model. A URL that works as a normal image may fail as a texture. Prefer an authorized same-origin path or initials. Avoid arbitrary URL proxies. Do not store member photos inside exported assets, shared persistent caches, logs or analytics.
4. Cache bounded, decoded face textures at a sensible size, initially 256 square. Use independent material instances. Key requests by current account, space, member and avatar revision or URL. Reject late completions after a photo change, departure, sign-out or space switch. Dispose resources when the last consumer is gone. One profile update changes exactly one face.
5. Use the room's light, a restrained outline and contact shadows to ground the reader. Keep the pose readable even from behind. Selecting a person can move to a front three-quarter view and open a small identity sheet. Show the member's name, “Reading” or “Browsing” and a self marker. Use a text equivalent in the people list. No permanent crowd of labels.

### Make the acting match the room

A browser stands within reach of a shelf, shifts their gaze, slowly prepares a reach, extends a mitten to a real spine, holds and settles. Keep feet planted. Use an occasional accent separated by long holds, offset by user so the group never moves together. In sparse spaces facing a free section is fine. If there is no book within reach, use a searching head turn or study the shelf label. Do not pantomime taking an invisible book, remove a real volume or make twenty people crowd the same two books.

A reader sits with hips on the chair, feet on the floor, knees clear of the apron and both hands supporting an open book. Fit the Windsor and wingback families separately. The authored seated pose begins near 0.43 m at the hips. The wing cushion is slightly higher. Correct the legs and feet where required. Measure each chair in the exported room. Move or suppress conflicting decorative desk props while occupied, restoring them when vacated. Keep the physical spine available to other people. The hand-held copy can use neutral cloth. Never render private PDF content on its pages.

For a state change use a brief, deliberate fade out at the old anchor and fade in at the new anchor with a settled pose. A properly grounded walk is optional only if safe routes and foot contacts can be verified. Never slide through a table, scale the person up from nothing, show two copies, or use a synchronized bobbing loop. Reduced motion uses immediate settled placements.

## 7. Establish what “online” and “reading” mean

Implement explicit, temporary room presence. A membership, an old `Reader.status` of reading, a bookmark, a running timer or a recent activity feed item cannot establish who is here now. The following are first-release defaults.

| Event | Representation |
| --- | --- |
| Open a visible authenticated space, including Index or a management sheet | One browsing character for this user in this space, including self |
| View a book's metadata, search, organize, discuss, or remain idle with the space visible | Keep browsing. Occasional gesture only. |
| Successfully display an active private reader, or choose an explicit “Read here” action for a physical or external book | Sit and hold a generic book. Provide a visible End reading action for manual sessions. |
| Close the reader, end manual reading, exit the associated book, lose access to it or fail to open it | Return to browsing if still present. Never silently change progress or write a study session. |
| Hide a tab, switch space, navigate outside the workspace, sign out, leave, get removed or disconnect | Stop renewing that tab's presence, explicitly leave when possible and let the server expire stale leases. Another visible tab for that same member keeps them present. |

A still reader may spend minutes on a page. Never require mouse movement or a page turn to stay seated. Treat a visible book-linked Study session as reading only if the user explicitly chose to share that state through Read here. Preserve study privacy. Show a concise explanation of the member-only presence behavior. Share only the coarse activity by default. The presence protocol needs no book ID, URL, notes, exact page, PDF, labels, reading history or timer duration.

### Implement the smallest reliable live transport

Prefer short, authenticated HTTP requests and shared PostgreSQL state compatible with the existing deployment. Do not rely on process memory, an indefinitely open Vercel function, browser-only broadcasts or a second login. Use the same API middleware and typed errors as the rest of Shelf. Proposed contract under the existing `/api/v1` prefix follows. Adapt names to repository conventions and document the final shape.

| Request | Purpose |
| --- | --- |
| `PUT /spaces/{spaceId}/presence/{sessionId}` with `state` and a monotonically increasing per-tab sequence | Join, renew or transition the caller's lease. Return the authoritative visible roster and server time. |
| `GET /spaces/{spaceId}/presence` | Read a lightweight member-only snapshot while the room is visible. Return one row per user with user ID, browsing/reading and assigned anchor ID. |
| `DELETE /spaces/{spaceId}/presence/{sessionId}` | Idempotently release only the caller's tab lease. Other tabs remain intact. |

- Add reversible migrations following the existing pattern. Scope leases to space, authenticated user and an unpredictable tab session ID. Include last accepted sequence and server-based expiry. Index lookup/expiry. Tie membership validity to the current join so leave and rejoin cannot resurrect an old session. Use server identity from the verified request and the existing policy check for every operation. Enforce payload bounds, activity enum, sane per-user session limits, request limits and project error conventions.
- Send join and activity transitions immediately. Start with a 15-second renewal, 45-second lease, and a jittered roster refresh about every 4–5 seconds while visible. Reuse a heartbeat response as the current roster. Pause when hidden, attempt an authenticated release, and renew promptly on visibility or connection recovery. Serialize updates, prevent stale responses or delayed retries from undoing a newer state, and invalidate the previous generation on teardown. Make close safe against a late renewal. No dependency on a successful unload request.
- Aggregate by user. Reading wins across valid visible sessions. Expiry of a reading tab falls back to browsing if another tab is still browsing. Never send another member's session identifiers to the client. Drop expired and inactive memberships at query time, clean stale rows in bounded batches, and remove leases on account/space deletion or member removal. Presence traffic must never bump shelf revisions, fetch the whole catalog, add activity events or persist a user history.
- Give each current member a stable slot number 0–19 shared across clients. A straightforward design assigns a free number under the existing space lock during join and backfills existing memberships deterministically. Enforce uniqueness per space for active assignments. Map each slot to one unique chair and one unique standing point in the manifest, with early slots distributed around inviting areas. The slot remains reserved while that member is offline. Changing state switches which anchor they occupy. Leaving frees the slot. Presence and avatar reloads cannot reseat other people. Other equivalent server-authoritative assignments are acceptable if they have the same guarantees.
- On failure, keep the catalog usable, mark presence unavailable, age out stale people and back off with jitter. Recover without duplicates. On loss of authorization, clear the room and account-scoped data immediately and follow Shelf’s current access-loss behavior. Distinguish offline from a confirmed empty roster.
- Register routes in the app, update `docs/openapi.yaml`, regenerate the client with `npm run gen:api`, and extend the typed client. Build a workspace-level `useRoomPresence` or equivalent that survives detail, PDF, Index and modal changes. Report actual open/close events from the reader lifecycle, including failure and cleanup. Keep the canvas a consumer of this data.

## 8. Enforce twenty current members per space, including the owner

This is a **membership limit**, independent of online state, avatar visibility, tab count and number currently reading. Apply it to each space. A newly created space starts with its owner at 1/20. Nineteen other people can join. Existing permissions still decide who can invite.

1. Inspect `internal/invites/invites.go` and its `accept` transaction. Preserve `db.LockSpace`, invite locking and validation order. For a valid invite used by an already-current member preserve idempotent success even when full. Inside the new or returning member branch, before inserting or reactivating membership, count rows for this space with `left_at IS NULL` under the same transaction and lock. Include the owner and offline members. Exclude departed and deleted-account history.
2. At 20 or more return a documented conflict such as HTTP 409 with code `space_full`. Do not consume an invite use, write a join event, advance revision, create a lease or modify the membership on rejection. Keep invalid, expired and unauthorized invite responses appropriately opaque. A former member rejoining is a new admission. Audit every other path that can create or reactivate a current membership. Reuse the same invariant and lock order.
3. Add a database constraint or unique slot strategy consistent with existing data. Ensure concurrent acceptances through different invites cannot both acquire the final place. Free assignments atomically on leave/removal. Test owner transfer if supported. Never delete or demote existing people to satisfy a migration. Preflight legacy spaces over 20. Preserve their access, block new admissions, surface the overage to their owner, and provide a documented safe transition. Until resolved, use an accessible roster for overflow without double seating. Do not let a partial backfill break startup or lock existing members out.
4. Expose current count and capacity through authorized space/member data. Keep `online` separate. Show a clear full state in Members, Invites and Join. Explain “This space has all 20 members. A spot opens when someone leaves.” Preserve invite management and revocation. A pre-existing valid invitation remains subject to capacity when accepted. Refresh after membership changes. Handle a race gracefully even if a client showed one available spot.

## 9. Keep the library fast and usable

**Recommended boundaries.** Keep new feature files together under `src/features/library/`. A React wrapper owns the viewport, loading surface, accessible results and toolbar. A scene controller owns the renderer, camera, picking and teardown. Separate layout, manifest parsing, book instances, reader instances and resource caching. A small presence hook lives above the conditional book and panel views. Put backend handlers and lease logic in a focused Go package registered through the existing router. Follow repository naming if a better boundary already exists. Avoid turning `App.tsx` into a 3D engine.

**Performance goals.** Measure on named hardware with the production build. Aim for a usable shell before downloading the room, an initial compressed room payload under 8 MiB, smooth 60 fps desktop navigation and at least 30 fps on a representative mobile device. These are engineering targets. Report actual results and tradeoffs. Measure load and active rendering separately. Use an empty room, two books, several hundred books, a capacity overflow and all twenty characters. Track transferred bytes, draw calls, frame time, triangles and texture memory.

- Start cheap. Lazy-load the scene only for an authorized Library view. Defer high-resolution details until the camera approaches. Avoid delaying login, Index, profile and deep-linked book detail with room assets.
- The supplied detailed reader has 44 meshes and about 10.8k triangles. Twenty naive clones can cost hundreds of draws. Build a cheaper distant representation from the same model, merge compatible pieces, instance shared static poses where practical and preserve the individual face. Use detailed accents only where visible. Check that optimization keeps the pose bindings and face UVs intact.
- Use bounded device pixel ratio and quality tiers, frustum culling, instanced spines, batched materials and limited shadows. Pause drawing on hidden tabs and fully covering dialogs. Use on-demand rendering during holds. Separate roster networking from GPU work. Limit competition with the existing 3D PDF reader. Handle resize, zero-size containers, lost WebGL contexts, development double mounts and rapid switching between spaces. Dispose listeners, timers, requests, animation mixers, render targets, materials and owned textures.
- Handle missing assets, slow loads, offline errors, disabled acceleration and repeated context loss. Keep an immediately usable Index, Add book, Resume and management controls with Retry library. Persist explicit view choices separately from a transient failure. An error should never leave a blank page or a permanent spinner.

**Accessibility.** Provide keyboard and screen-reader access to every book and action using real DOM elements. Keep the Index a first-class preference. A user should be able to open a book, resume, add, find a friend and manage a space without entering the canvas. Use visible focus, clear names, adequate contrast, generous touch targets and a way to jump past the room. Avoid reading out every heartbeat. Respect reduced motion and browser zoom. Escape closes the topmost UI first. Keep focus inside an open dialog and return it to the initiating control or a meaningful replacement. Test Arabic and English titles, names and initials. Avoid communicating availability or reading status through color alone.

## 10. Build in reviewable steps

Work through these steps in order, correcting issues as you find them. Keep each slice runnable and carry on until the feature works end to end.

| Step | Implement | Evidence before moving on |
| --- | --- | --- |
| 1 | Baseline current routes, capabilities, shortcuts, query behavior, membership writes, private-reader lifecycle and visual references. Record pre-existing failures. | A short parity checklist and screenshots of the starting page |
| 2 | Derive empty-room assets, manifest, camera presets and anchor validation. Integrate a lazy viewport in the actual workspace. | W-like home view, close row, overview on portrait, all chair and standing IDs shown in development |
| 3 | Redesign the surrounding controls and render the real catalog. Open and close one actual book, add a second and find it. | A usable end-to-end flow with real data, an empty room, no-match results and working Index |
| 4 | Finish filters, navigation, secondary features, mobile sheets, reduced motion and fallback. | Keyboard-only and touch walkthroughs including direct links, Back, Resume and management |
| 5 | Implement capacity and stable positions, migrations, presence, client types and real reader events. | Database concurrency test and two independent authenticated browser sessions with matching rosters |
| 6 | Connect character clones, photos, fallback initials, reading and reaching. Tune scale and lighting in the actual room. | Close and wide stills with different identities, correct seat contact and no visible intersections |
| 7 | Exercise failures, full occupancy, large spaces and rapid switching. Profile, optimize, rerun checks and document asset rebuild and operation. | Measured results, final screenshots, reproducible commands and remaining limitations |

### Verification checklist

Follow `AGENTS.md` for Agentic QE. Use the existing setup or initialize it as instructed. Use the matching AQE workflow for quality work and run the actual project tests. Keep CI coverage of the old shelf's behavior while updating visual or structural expectations that the redesign intentionally supersedes. Look at `tests/shelf3d.test.tsx`, `book-index-parity.test.tsx`, `shelf-sort-filter.test.tsx`, `shelf-polling.test.tsx`, `book-sounds.test.tsx`, `w4-core-members-invites.test.tsx`, `study.test.tsx` and the private reader tests. Use real browser rendering for graphics checks. DOM test doubles alone cannot prove a scene is visible.

- [ ] Layout tests cover 0, 1, 2, last slot, next row, next bay, last available slot and capacity plus one. Each ID resolves to exactly one physical address. Repeated polls, a filter change and edits leave unrelated spines in place. Test multiple pages, a revision change mid-fetch, a duplicate cursor and retry.
- [ ] Add, manual entry, import, edit, cover change, trash, restore and failed mutation reconcile in two sessions. With healthy foreground connections a remote catalog change appears within one normal poll plus network time. Coordinate expected timing with `useShelfPolling`, currently about 15 seconds with jitter. Preserve camera and local search.
- [ ] Open from a spine, search, Resume, Index and a direct URL. Back, Escape, refresh, close and unavailable-book recovery work. Existing reading progress, study controls, tags, collections, reviews, discussions, privacy and permission checks still work.
- [ ] Verify capacity 1/20 at creation, 19→20 succeeds, 20→21 fails, a valid current member can retry, a former member cannot bypass the limit, and leaving frees exactly one place. Race two independent valid invites for the last place. Assert a single winner, no use consumed by the loser, no duplicate assignment, and correct revision and event counts. Run migration up/down/up on disposable data, including legacy over-capacity cases.
- [ ] Exercise unauthorized and cross-space requests, malformed state, removed members, leave/rejoin, two tabs, two devices, delayed responses, reconnection, stale lease expiry and logout. Check that a presence write never changes an ETag for the catalog. Inspect payloads for unintended disclosures and stale avatar reuse.
- [ ] Two visible signed-in users see the same seats and mode within a healthy refresh cycle. A third offline account has no body. Reading for several minutes without touching the keyboard stays seated. Closing one of two tabs does not erase the other. A crashed client disappears within one lease plus a roster refresh.
- [ ] Check twenty seated, twenty browsing, a mixed group, simultaneous mode changes, sparse shelves and no books. Verify no overlapping heads, feet through floors, hands through books, chairs clipping torsos or intersecting lamps. Confirm two distinct real test profile photos, a changed photo, a missing one, a failed load and initials. Avoid using private production identities in evidence.
- [ ] Test wide desktop, 1366×768, tablet, 390×844, 360×800 and landscape mobile. Check mouse, touch, keyboard, reduced motion, theme, zoom, screen-reader equivalents, slow networks and forced WebGL failure. Repeat ten room and PDF open/close cycles. Inspect memory, duplicate handlers, extra canvases, request count, console errors and focus.
- [ ] Compare the browser room with W/D/P at comparable camera positions. Explain the deliberate empty shelf changes. Fix flat materials, illegible faces, poor exposure, flipped covers and furniture placement before signing off.

Run the project checks from the root. Use the disposable PostgreSQL setup and test environment variables in `.github/workflows/ci.yml` for integration and race tests. Keep migration and destructive tests off production. Add new checks to the existing workflow where appropriate.

```sh
npm run gen:api
npm run check:api
npm run typecheck
npm test
npm run build
go test -race -p 1 ./...
```

Inspect actual results, including skipped database tests. Re-run after fixes. If a dependency or credential is absent, identify exactly which checks remain unverified and what evidence is available. Do not equate a working screenshot or a health command with passing integration tests.

## 11. Final handoff

Deliver the functioning space route, optimized room and reader assets, reproducible Blender export and manifest, catalog integration, twenty-member enforcement, live presence, migrations and rollback notes, OpenAPI and client updates, regression tests and browser evidence. Document the presence timing and privacy behavior, chair mapping, fallback and how to adjust the room safely in the future.

Show the user the empty room, the two-book space, a close book selection, a seated reader beside a browsing member with different faces, full occupancy and a phone view. Include the commands run, real test outcomes, measured loading and rendering costs and unresolved visual or behavioral issues. Identify any assumptions that changed during implementation. Leave deployment settings and production untouched.

The final review question is simple. Can someone open their own space, recognize their books and friends inside this particular library, read together, and still use every important Shelf feature without learning a game? Verify that experience in the running application.
