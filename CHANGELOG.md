# Changelog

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
