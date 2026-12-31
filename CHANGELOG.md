# Changelog

## 0.21.2

- Sign-in and the library open without loading the whiteboard editor. Reader assets download when you save a book for offline use. Existing offline books keep the reader available during upgrades.
- The 3D library loads shelf covers as they come into view and switches from distant previews to original artwork up close. Pulling out a book updates only its animation data on the GPU.
- Repacked the room textures without changing decoded pixels, geometry, lighting or graphics settings.

No database migration is required after schema 0040.

## 0.21.1

- Reduced background requests when you're alone in a room or the shared whiteboard is idle. A new arrival can take about three seconds to appear. A first remote edit on a quiet board can take about five seconds to appear.
- Batched room roster reads and sped up portfolio PNG exports while preserving the artwork and privacy checks.
- Shared duplicate PDF reads within a single open reader and removed a second encoding pass when saving page annotations.

No database migration is required after schema 0040.

## 0.21.0

- Added a **Select** cursor tool to both the 3D Folio and 2D Flat book readers. Click, Shift-click, or drag a marquee box to select drawings, pencil strokes, highlights, text labels, and handwritten notes, drag the selection to move it rigidly within the page, or remove it with the **Remove** button or `Delete`/`Backspace` (with single-step Undo/Redo).
- Added in-reader audio and music controls. Personal music and room ambience now stay accessible from the reading page via a quick Play/Pause button in the header, full volume/mute/stop/browse controls inside **Room audio**, a quick radio mute toggle, and a **Turn radio off** action when near the globe radio.
- Muting **Room audio** now also silences personal music without overwriting your saved personal mute preference, and **Personal music** explains when room audio mute is active.

No database migration is required after schema 0040.

## 0.20.0

- Save private reading copies on a trusted device. Open downloaded books offline, keep page and annotation drafts, then reconnect with the same account to sync. Sign-out and account changes remove local copies. A disconnected device learns of remote revocations only after reconnecting.
- Export personal reading notes, labels, bookmarks and highlights as Markdown. Public portfolio owners can download high-resolution reading cards and share links with public-only previews.
- Choose a local lighting preset and mix rain, hearth and page sounds. Batching the reader model reduced measured draw calls from 38 to 20 per avatar.
- Explore public spaces from a guest room or the space picker. Add open editions to a private shelf without copying files or another reader’s progress.
- Public spaces now start with quiet participation. After 24 hours and saved reading progress, members can use owner-enabled chat and reactions. Voice and shared tools require individual approval. Owners can pause communication.
- Improved catalog navigation, keyboard focus and Drive ownership checks. The chapter backfill tool can apply a reviewed selection and detect changed results.

Thanks to GoBloxy for the independent Drive permission fix adapted from #277. The role hierarchy and additional moderation proposal are excluded.

No database migration is required after schema 0040. See [offline reading](docs/PDF-READER.md), [public room policy](docs/PUBLIC-COLLECTION.md) and [avatar benchmark](docs/performance/reader-batching.md).

## 0.19.0

- Browse 800 open editions in Midnight Shelf at `/library` without signing in. Read PDF, EPUB and XHTML books, or upload a private EPUB to your own space.
- Label shelves, organize books by collection, start a shared focus timer and schedule book club meetings.
- Choose Low, Medium or High graphics. High keeps the reader at full resolution during page turns. Running, Book Bonk, chat and the whiteboard controls now work more smoothly.
- Editors can review the impact of deleting a book, restore it from Trash or confirm permanent deletion.
- Platform administrators can manage accounts and spaces, inspect storage and review an audit log at `/admin`.
- Hosts can connect in-app feedback to Linear.

Thanks to GoBloxy for the public library, deletion controls, administration, feedback and room layout work in #254, #276, #278 and #279, and to sohayla314 for reporting the Book Bonk issue in #253.

Apply migrations `0036` through `0040` before deploying. Follow [the self-hosting guide](docs/SELF-HOSTING.md) to grant the first administrator role. Feedback delivery requires `LINEAR_API_KEY` and `LINEAR_TEAM_ID`.

## 0.18.0

- Create public spaces or keep them invite-only. Discover groups, preview open books in 3D and join with a Shelf account.
- Add open editions to any space. The collection and guest reader build on GoBloxy’s work in #236 and #246.
- Manage room permissions, review reports and ban members. Existing spaces stay private.
- Each space supports 500 members and 36 simultaneous room occupants.

Apply migration `0035_community` before deploying the API.

## 0.17.0

- Explore the room in third person. Press V to switch views or use the camera button. Toggle High graphics to adjust rendering quality.
- Walk between the desks more easily and take a seat on the sofa. Sign-in and account controls now fit smaller screens.
- Import chapters from a PDF outline or review chapter suggestions from Open Library, Harvard Library, the Library of Congress and Crossref.

No database migration or configuration change is required. The optional chapter backfill runs separately from deployment.

## 0.16.0

- Open Shelf at https://readonshelf.vercel.app/ and sign in with Google.
- Look for the new open-book mark on the welcome screen, installed app and shared links.
- Explore the library and reader in the illustrated README, with separate guides for hosting and development.

No database migration is required. See [Changing domains](docs/SELF-HOSTING.md#changing-domains) for the origin settings.

## 0.15.0

- Tap with Pen or Pencil to draw a single dot. Drag to draw a line.
- Select Text or press 8 to type directly on a PDF page. Choose Handwriting or another font from the bottom bar. Tap outside to save or press Escape to cancel.
- Edit existing handwritten notes with Text or Hand. Original strokes remain intact until you change the note.

Deploy the reader and annotation API together. No database migration is required.

## 0.14.0

- Resize private notes by dragging the divider or using the arrow keys. Double-click the divider to reset its width. Expand the canvas to fill the reader and restore it without closing your notes.
- Keep selected text readable on the light Excalidraw canvas, including when Shelf uses a dark theme.
- Add editable text labels to flat and 3D PDF pages with the Text tool or shortcut 8. Choose a font, size, color, alignment and opacity. Drag a label to move it on the page.

No database migration is required. Release the reader and annotation API together. Exported PDF labels preserve their appearance as images.

## 0.13.0

- Tap with the pen or pencil to type an editable handwritten note. Drag to draw as before.
- Highlight selectable PDF text across facing pages, then copy, recolor or remove the selection. Scans still support freehand highlights.
- Read with sharper 3D zoom, dark paper and reversible page turns. Keep page navigation in sync when a small wheel gesture crosses the zoom threshold.
- Choose a book and edition during batch PDF import, including for scans without metadata. Batch uploads protect existing PDFs from replacement.
- See study progress and resume a book from the space catalog. Follow direct book links through sign-in.
- Stay seated when returning from a book. Use larger drawing controls and keep keyboard focus inside private notes on phones.

No database migration is required. Deploy the API and reader together to preserve note and highlight group data.

## 0.12.0

- Choose a space from the home catalog before loading the 3D room. Cards show books, members, role and the most recently visited space on this device.
- Create a space or review an invite link from home. Existing links still open directly.
- Improve touch targets, keyboard focus, reduced motion and 2D handwriting samples on mobile and tablet.
- Add regression checks for seated book switching and large private notebooks. Document how bulk PDF storage works with Drive.

No database migration is required.

## 0.11.0

- Reopen a verified Drive PDF in the same signed-in tab without another download. Shelf still checks your access. Up to six PDFs fit in a 96 MiB memory budget.
- Each space has one owner. The Admin preset lets members manage books and invite others while the owner keeps control over roles and storage.
- Transfer a Drive-backed space from Members. The recipient accepts, connects their Drive and verifies the copies before ownership changes. The original files remain in the previous owner’s Drive.

### Upgrade notes

Apply `0034_single_owner` before deploying. It retains the recorded owner and converts other owners to admins, preserving their library and invite permissions. Resolve any mismatch between the stored owner and connected Drive first. Finish or cancel pending transfers before rolling back. The down migration does not restore former co-owners.

## 0.10.0

### Books and PDFs

- Retrying a cover now works for older Open Library books that redirect to numbered Internet Archive collections. ([#225](https://github.com/AHMEDxHAGAG/Shelf/pull/225))

- Open a Drive book automatically as a space member. The reader shows download progress, verifies the file and offers a retry if interrupted.
- Save larger handwritten PDFs in batches and resume interrupted offline saves. The annotation budget is now 24 MiB per PDF per member.
- Open a private canvas from book details or the reader. Notes stay with the book when a PDF changes. ([#216](https://github.com/AHMEDxHAGAG/Shelf/issues/216))
- Import up to 50 private PDFs at once. Review detected titles, ISBNs, first-page covers and chapter outlines before uploading. Resolve duplicates and retry failed files individually. Scans without embedded text may need manual details. ([#230](https://github.com/AHMEDxHAGAG/Shelf/pull/230))
- Optionally compress a PDF in your browser before uploading. Compare sizes and keep the original if compression does not help. The 50 MiB upload limit still applies. ([#226](https://github.com/AHMEDxHAGAG/Shelf/pull/226))
- Retry failed cover downloads at a smaller size, see which identifier caused a duplicate-book warning and load whiteboard fonts locally. ([#227](https://github.com/AHMEDxHAGAG/Shelf/pull/227))

### Live library

- Study from the room or reader with focus presets, goal progress and an opt-in leaderboard. ([#215](https://github.com/AHMEDxHAGAG/Shelf/issues/215))
- Select or switch books from your seat without moving back to a shelf. ([#217](https://github.com/AHMEDxHAGAG/Shelf/issues/217))

- Offer a book to another reader. They can accept or decline without changing access to private files. ([#228](https://github.com/AHMEDxHAGAG/Shelf/pull/228))
- Press Enter to open the lower-left chat or send a message and Escape to close it. Other readers see a temporary typing indicator above your avatar. Draft text stays private. ([#229](https://github.com/AHMEDxHAGAG/Shelf/pull/229))
- Recover voice chat after browser playback restrictions and interrupted connections. Opening another tab no longer hides the active voice session. ([#231](https://github.com/AHMEDxHAGAG/Shelf/pull/231))
- Wave, cheer, shush or give a nearby friend a playful book bonk. Readers can disable targeted bonks. ([#232](https://github.com/AHMEDxHAGAG/Shelf/pull/232))
- Search Openverse and Wikimedia Commons for music and listen in a personal mini-player while browsing. Music stays out of voice chat. YouTube Music searches open separately. ([#233](https://github.com/AHMEDxHAGAG/Shelf/pull/233))

### Upgrade notes

Apply `0031_presence_typing`, `0032_room_emotes` and `0033_private_boards` in order. For an application rollback leave these additive migrations in place to preserve private notes. Drive downloads now use server bandwidth. See the [release guide](docs/RELEASING.md).

## 0.9.2

- Added public privacy and terms pages to the sign-in screen, including contact details, Google Drive permissions and instructions for managing shared files and deleting an account.

## 0.9.1

- Fixed the invalid key error when a reader first opens a shared PDF in Google Picker. Check both website restrictions in [Google Drive setup](docs/GOOGLE-DRIVE.md).

## 0.9.0

- Space owners can connect Google Drive for new PDFs and copy existing books with verification. Readers use their own Google account for access. Apply `0030_space_drive` and follow [Google Drive setup](docs/GOOGLE-DRIVE.md) before rollout. Keep legacy storage available during testing.
- Save pending ink, bookmarks and reading positions on this device. Shelf batches updates, sends changed pages and retries after reconnecting. Signing out clears unsynced drafts.
- Added `idb` for browser storage and `fake-indexeddb` for tests.

## 0.8.0

- Prefer a built-in microphone when a Bluetooth headset would lower playback quality. Choose and remember a microphone from the library or reader.
- Swipe and tap to turn 2D pages, pinch or double-tap to zoom, pan and choose paper tones. No new dependencies or database changes.

## 0.7.0

- Save each reader’s PDF page and show shared positions in book details and Bookmarks. Apply migration `0029_pdf_positions` before deployment.
- Fit landscape pages on first open, keep quick touch marks and use pressure or a hold to adjust ink weight. No new dependencies.

## 0.6.0

- Switch between flat 2D pages and the 3D book. Adjust zoom and navigate from the side controls, or select another book without leaving your seat.
- Adjust each drawing tool separately. Highlights stay translucent across colors and PDF exports. Drawing near corners no longer turns pages.
- Mix radio, voices and individual readers from the book. Reader audio keeps a consistent tone while people move around the library.
- Reuse recently viewed 2D pages and adapt 3D detail during motion on slower devices. No database migration or new dependencies are required.

## 0.5.0

- Attach a private PDF when adding a book. Navigate one page at a time when zoomed and switch between 2× and a full spread on mobile.
- Hold Shift to walk faster. Merged #212 for the shared lounge whiteboard and stuck-key fixes. Apply `0028_whiteboard` before deployment.

## 0.4.0

- Share a looping local audio file across the room with independent volume and microphone controls. Direct links remain private. Apply migration `0027_room_stream` before deployment.
- Reduce room geometry, pointer processing and layout work. Let the PDF reader sleep on a stationary page.

## 0.3.0

- Editors can move a book within a row or across rows and bays. See the neighboring covers before saving. Apply migration `0026_shelf_order` before deployment.
- Replaced X Song with personal audio loops. Choose a local file or paste a direct HTTPS link to your own audio from a host that permits cross-origin playback. The two shared stations remain available.
- Reduced rendering work during movement and idle time, shelf texture memory and book geometry complexity.

## 0.2.2

- Added a rolling whiteboard with Excalidraw and stylus pressure controls. Open it in the library or from More. Drawings are saved locally in this browser for the current space.
- Added arrival alerts and a speaker toggle. Voices fade with distance and remain connected during short tab switches. Losing access or letting the room lease expire stops microphone capture.
- Added a radio station. Apply migration `0025_radio_xsong` before deploying.

## 0.2.1

- Open private PDFs on browsers without native Map upsert methods. Empty accessible editions now return 204 for metadata.
- Join proximity voice muted by default. Keep the microphone state while reading or switching tabs and remember an explicit exit per space.

## 0.2.0

- Added visible seated controls, clearer walking prompts, touch zoom, and better chair navigation. Improved book lighting, the hand-to-desk transition and WebGL recovery.
- Made navigation history and titles consistent across library panels. Added explicit saves, deletion prompts, recoverable edit conflicts and better loading states.
- Fixed collection refreshes, public portfolio requests, book pagination, chapter bounds and note associations. Tightened space isolation, request handling and private PDF cleanup.
- Added contributor guidance, GPLv3 source and asset notices, reproducible dependency credits and the stage-to-production release process.

Self-hosters should check the [maintenance secrets](docs/RELEASING.md#scheduled-cleanup). This version adds no database migration.
