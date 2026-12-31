# Private PDF and EPUB readers

For creator-owned Google Drive storage, see [Google Drive setup and migration](GOOGLE-DRIVE.md). The range proxy handles both Drive and legacy PDFs. The object store instructions below apply to legacy PDFs.

Reading direction is configurable as LTR or RTL in **Book & light** and saved
per book in browser preferences. RTL reverses physical page placement, edge peels,
turning gestures and Left/Right keys; Next/Previous and PageDown/PageUp keep their
logical meaning. PDF page numbers, text orientation, and stored ink coordinates
are unchanged, including for vertical CJK PDFs with right-to-left page order.

Tracks [Shelf issue #54](https://github.com/AHMEDxHAGAG/Shelf/issues/54).

## Private EPUB editions

Attach an unlocked, text-based EPUB up to 50 MiB when adding a book or editing an edition. Shelf reads the package metadata and navigation or NCX outline. Existing chapter lists stay intact. The reader displays an embedded JPEG or PNG cover privately. It extracts text from the spine and ignores embedded media, scripts, remote resources and publisher styles.

In **Book settings**, choose type size, typeface, margins and reading direction. Both Folio and flat mode use the same numbered passages so changing typography preserves progress and bookmarks. Freehand ink is tied to page coordinates and can shift relative to words when typography changes. The authenticated attachment API checks the archive and file digest before committing it. EPUB uses the existing private storage and range endpoints.

## Handwriting and private notes

- Select **Text** (shortcut **8**) and tap a page in either view to add a private label of up to 256 characters. Type directly on the page. Choose a color, font (including Handwriting), size, alignment and opacity from the bottom bar. Scroll the bar sideways on narrow screens. Press Ctrl or Cmd + Enter to save. Tap an existing label with **Text** or **Hand** to edit or remove it. Drag it with **Text** to move it on its page.
- Labels use the optional `label` style on a saved note. The annotated PDF preserves the appearance of each label as a transparent image. Labels remain editable in Shelf.

- With **Pen** or **Pencil**, tap to draw a dot or drag to draw a line. Open existing handwritten notes with **Text** or **Hand**. They keep their original strokes until edited, then become editable labels.
- Choose **Highlighter** and tap a word or drag across text. A selection can span both visible pages in 3D. With **Hand** or **Highlighter**, tap the mark to copy selectable text, recolor it or remove it. A grouped edit has one undo step. Scans and pages whose text layer is unavailable still support freehand marks. The PDF text layer determines what can be copied.
- **Hand** puts drawing tools away. **Book settings → Dark paper** changes the display in both views and dims the 3D desk. Saved ink and exported colors stay unchanged.
- Notes and highlight groups use optional `note` and `group` fields on the existing private JSONB strokes. Release the updated API before or with the client. No schema migration is needed. Notes count as one mark each and highlighted lines as one mark each. Export draws the handwriting as paths. A note on blank padding around a differently sized PDF page moves inside that page's edge on export.

In both PDF views, the reader saves changed pages and bookmarks separately from the PDF file. Google Drive and legacy object storage use the same annotation API. A **Retry save** warning means a server save is pending. Keep the reader open and export a marked copy before discarding edits or signing out. Signing out clears local drafts.

- Each member can annotate up to 2,000 pages per PDF with up to 3,000 strokes per page and 60,000 in total. Each stroke retains up to 500 points. A page can hold 2 MiB of encoded strokes. PostgreSQL enforces a 24 MiB budget for the saved marks and bookmarks, measured as JSON text.
- A PUT accepts up to 3 MiB. Large partial edits are sent in batches of whole pages. Background saves and reader saves advance the draft version after each successful batch. GET returns a page cursor when needed. Follow `next_page_after` using `after_page` and restart if the version changes.
- Open **Private notes** on the book details page or in the reader toolbar. On narrow screens use **More reader controls**. The canvas belongs to the signed-in reader and the book, so replacing the PDF leaves these notes in place. The room board, other members and public profiles have no access.
- Migration `0033_private_boards` stores each element separately. A drawing or text element may use up to 1 MiB. There is no overall note-count limit. File attachments and embeds are excluded. Local drafts sync on reconnect. Independent edits merge automatically and conflicting changes to the same element prompt for a choice.

## Implemented scope

Shelf uses the PDF.js compatibility build for both the UI and the range worker. This includes browsers without native Map upsert methods. Members who join after an upload can open that PDF immediately. Empty accessible editions return 204 for metadata. Unknown editions and requests without membership remain unavailable.

The animated reader adapts [Folio](https://github.com/proclus381/folio) under GPLv3. It uses Three.js, PDF.js and pdf-lib. See the [source and asset credits](../THIRD_PARTY_NOTICES.md).
- **Relational schema:**
  - `db/migrations/0007_edition_pdfs.{up,down}.sql`:
    - `shelf.pdf_upload_attempts` durable upload & cleanup ledger (outlives edition/book deletion so object keys remain available for retry).
    - `shelf.edition_pdfs` private attachment table with a composite foreign key to `shelf.pdf_upload_attempts` guaranteeing relational consistency between each attachment and its attempt scope/uploader.
    - `shelf.edition_pdf_cleanup` trigger queues retired or deleted attachments into `cleanup_needed` without performing storage HTTP calls inside DB transactions.
  - `db/migrations/0010_pdf_annotations.{up,down}.sql`:
    - `shelf.pdf_annotations` private per-user annotations, highlights, and bookmarks keyed by `(pdf_id, user_id)` with `ON DELETE CASCADE` on `shelf.edition_pdfs(id)`, `FOREIGN KEY (space_id, user_id)` to `shelf.members`, and optimistic `version` concurrency control.
    - Chapter `start_page`/`end_page` boundaries (`1..100000`) are owned by `db/migrations/0009_page_tracking.{up,down}.sql` and reused here for PDF outline page boundaries.
- **Environment-driven Neon Private Object Storage & S3-compatible boundary (`neon.ts`, `internal/pdfs/storage.go`, `internal/pdfs/storage_compat.go`, `cmd/pdfstoragecheck/main.go`):**
  - `neon.ts` declares the dedicated private bucket `"shelf-private-pdfs"` without replacing existing Neon Postgres or Neon Auth configuration.
  - Explicit `PDF_STORAGE_*` variables (`PDF_STORAGE_BUCKET`, `PDF_STORAGE_REGION`, `PDF_STORAGE_ENDPOINT`, `PDF_STORAGE_ACCESS_KEY_ID`, `PDF_STORAGE_SECRET_ACCESS_KEY`, optional `PDF_STORAGE_SESSION_TOKEN`) always take precedence.
  - Neon S3 variables (`AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, plus optional `AWS_SESSION_TOKEN`) are resolved **only** when a private S3 endpoint is explicitly configured via `PDF_STORAGE_ENDPOINT` or `AWS_ENDPOINT_URL_S3`, defaulting `Bucket` to `DefaultNeonPrivateBucket` (`"shelf-private-pdfs"`) unless `PDF_STORAGE_BUCKET` overrides it.
  - Never infers credentials from `DATABASE_URL`, never reads or falls back to `BLOB_READ_WRITE_TOKEN` / `BLOB_PUBLIC_HOST`, and never falls through to unrelated default AWS credentials/profiles.
  - Missing or partial storage configuration fails closed on PDF endpoints with `503 storage_unavailable` while the rest of Shelf starts and runs normally.
  - Presigned PUTs expire in 5 minutes, require `If-None-Match: *`, bind exact `Content-Length` and SHA-256 checksum, and use server-generated UUID object keys only.
  - Upload verification checks `HEAD` (size, SHA-256, `application/pdf`, ETag) and a 5-byte `Range: bytes=0-4` read pinned with `If-Match: ETag` confirming `%PDF-`, strictly outside DB transactions.
  - Opt-in live compatibility check: run `go run ./cmd/pdfstoragecheck` (or `SHELF_RUN_LIVE_PDF_STORAGE_CHECK=1 go test ./internal/pdfs -run TestLiveStorageCompatibility`) against a configured bucket to verify presigned PUT (`If-None-Match: *` + SHA-256 + `Content-Length`), HEAD checksum, `If-Match` Range GET, denied anonymous reads, and cleanup deletion.
- **Membership-gated HTTP lifecycle, private annotations & single-ledger quotas (`internal/pdfs/handlers.go`, `internal/pdfs/annotations.go`, `internal/pdfs/repository.go`, `internal/policy/routes.go`, `docs/openapi.yaml`):**
  - `GET /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf` (`M`): returns private PDF metadata with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`. Never exposed on public portfolios (`/u/{handle}`).
  - `POST .../pdf/upload-intent` (`A|E`): enforces mandatory `legal_attestation: true`, 50 MiB ceiling, filename/SHA-256 validation, advisory-locked per-user rate/concurrency limits, and single-ledger physical byte quotas (500 MiB/space, 1 GiB/user).
  - `POST .../pdf/complete` (`A|E`): verifies uploaded object outside DB transactions, then atomically rechecks physical quota, retires any replaced edition PDF, and commits the new attachment inside `WithSpaceLock`.
  - `GET .../pdf/content?pdf_id={uuid}` (`M`): rechecks active space membership on every Range request, pins to `pdf_id` (`409 stale_version` on replacement), returns `X-Shelf-Pdf-Id`, and bounds chunks to `MaxDeliveryChunkBytes = 2 MiB` pinned to the verified ETag (`If-Match`).
  - `DELETE .../pdf` (`(M & uploader) | E | D | O`): retires the attachment immediately and queues async storage deletion.
  - `GET /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf/annotations` (`M`) and `PUT .../pdf/annotations` (`M`): private per-user annotations, highlights, and bookmarks scoped to `(edition_pdf.id, auth.Subject)` with atomic optimistic versioning (`ON CONFLICT DO NOTHING` + conditional `UPDATE`, returning `409 stale_version` even on concurrent first writes), bounded payload/page/stroke validation, and strict cross-member isolation.
  - `PUT /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters` (`E`): preserves existing `start_page` boundaries on retained chapters when omitted in normal rename/reorder edits, clears on explicit `null`, and updates on explicit integer values.
- **Maintenance cleanup (`internal/pdfs/cleanup.go`, `cmd/maintenance/main.go`):**
  - Reconciles expired `pending` and `cleanup_needed` attempts outside DB transactions with a 10-minute `CleanupGrace` window.
- **Frontend private upload & lazy 3D/2D reader (`src/features/pdfs/`):**
  - `PrivatePdfPanel` integrated into `BookDetailDialog` with mandatory legal-rights attestation checkbox, client-side `%PDF-` / 50 MiB / SHA-256 validation, lazy PDF.js page-count detection, and replace/delete controls.
  - `PrivatePdfReaderModal` strictly lazy-loaded via `React.lazy`:
    - Uses `pdfjs-dist` v6.5.438 with `enableXfa: false`, `disableAutoFetch: true`, `disableStream: true`, `useSystemFonts: false`, and self-hosted worker, `cmaps/`, `standard_fonts/`, and `wasm/` emitted under `/pdfjs/`.
    - Custom bounded `PDFDataRangeTransport` (`rangeTransport.ts`) with `X-Shelf-Pdf-Id` pinning and immediate purge of canvases, Three.js resources, transport, and annotation/search/outline UI state on access revocation or replacement.
    - Identical byte ranges share a queued or in-flight fetch within one reader session. Each PDF.js request receives its own buffer. The scheduler discards completed reads so subsequent fetches recheck access.
    - Three.js curved two-page open-book 3D view with interactive margin-drag page turning (hinged curved page mesh), daylight/lamp/candle/dark lighting presets, keyboard parity (`ArrowLeft`/`ArrowRight`/`PageUp`/`PageDown`/`Home`/`End`/`Escape`), and automatic 2D canvas + reduced-motion fallback.
    - Personal annotation toolbar (pen, pencil, highlighter, eraser, undo/redo, page bookmarks) backed by a single serialized persistence controller (`annotationPersistence.ts`) with immutable snapshots, monotonic local revisions, gated editing until initial load succeeds, flush-on-Close/Escape with explicit retry/reload/discard on failure/conflict, and full purge on account change or session invalidation.
    - **Local recovery and sync.** After an authorized load, each completed stroke, bookmark change and page turn queues an IndexedDB checkpoint. Keys include the account, space, book, edition and PDF. The browser retains pending changes, including private ink, until acknowledged, discarded or cleared on sign-out or session invalidation. Opening an edition requires network access unless the reader explicitly saves a download. Browser eviction or clearing site data can lose unsynced work.
    - The reader batches saves after 5 seconds idle, checks for changes every 15 seconds and flushes on close, tab hide and reconnect. With no IndexedDB support it uses short network debounces. A failed save offers **Keep on this device and close** only for backed-up changes. Closed books retry pending marks and physical pages while the same account has Shelf open. Chapter changes wait for the open reader to recheck progress and edition versions, permissions and backward movement confirmations.
    - A partial annotation PUT sends only changed page arrays and includes the bookmark list only when it changes. Empty arrays erase a page or clear bookmarks. The server checks the version and merged limits in one transaction. Stale drafts require review on reopen. A stale physical page cannot overwrite a different last page via replay. Deploy the API with the client or first.
    - Bounded/lazy cancellable in-book text search (`searchAndOutline.ts`), PDF outline viewer with explicit user-reviewed chapter import (saving `start_page` boundaries via `PUT .../chapters` with confirmation on destructive removal), chapter-boundary page sync (sequencing chapter transitions before page bookmarks and prompting before backward chapter unchecks), zoom controls, and reading loupe magnifier.
    - Lazily loaded `pdf-lib` local annotated PDF export (`exportPdf.ts`) using only the member-authorized PDF bytes and the current user's own marks, accurately mapping CropBox/MediaBox and page rotation (`0`/`90`/`180`/`270`).

## Reading offline

Choose **Save for offline** under a private edition while online. The download control shows the file size, progress and an estimate of storage use. Wait for **Available offline**. The app checks the authorized byte ranges and SHA-256 digest before saving the file, personal page, marks, bookmarks and notes in IndexedDB. Public editions stay online. To remove a copy, choose **Remove** in the same place or on the offline shelf.

Open Shelf without a connection or choose **Open downloaded books** in the offline banner. Reconnect with the same account to sync local drafts. If another device edited the same marks, reopen online to review the conflict. Removing a download leaves pending drafts available for sync. Sign-out and switching accounts discard local copies and drafts.

Use a private browser profile. Downloads are visible to people with access to the profile and subject to browser eviction. The offline shelf checks the last verified session expiry. It cannot detect remote revocation during disconnection. Online access checks run on startup, focus, reconnection and every minute. Loss of membership, a missing or replaced attachment, and confirmed access denial invalidate the affected downloads. Temporary network failures leave the copy intact.

The production build generates a versioned service worker from `scripts/offline-worker.js`. It installs the navigation shell first. Save for offline waits for the worker to cache the public PDF.js, notes and Folio assets before storing a book. Updates check the count of downloaded books and preserve the full reader when needed. Failed downloads can resume by fetching missing assets on retry. Authenticated requests, range requests and API routes bypass its cache. Navigation prefers the network and falls back to the prebuilt shell. A secure origin with IndexedDB and service workers is required. To test, run a production build and preview on localhost, wait for a download, disconnect the browser and reload. Verify a bookmark, page turn and private note survive another reload. Restore connectivity and check sync before signing out. Reload offline again and verify no private books remain.

## Storage deployment requirements

Configure a dedicated private S3-compatible bucket (or deploy `neon.ts` via `neon deploy` to provision `"shelf-private-pdfs"`) with public access blocked, no public domain/website, and narrowly scoped credentials for `GetObject`, `PutObject`, `DeleteObject` on `pdfs/*`. Do not reuse the public cover Blob store.

Use exact frontend origins in bucket CORS for browser direct PUT uploads: allow `PUT`, allow headers returned by signing plus `Content-Type`, `If-None-Match`, `x-amz-checksum-sha256`, `Cache-Control`, and expose `ETag`.

## Operational checks

1. **Live storage verified.** [Run 52555172880](https://github.com/AHMEDxHAGAG/Shelf/actions/runs/52555172880) verified conditional writes, SHA-256, conditional range reads, denied anonymous access, production-origin Chromium upload and probe cleanup. Repeat the check after bucket or CORS changes.

## Updating Folio

The last reviewed upstream revision is `d973579d2fd72b6234d0f2ff2da7f64c4da2af53` (1.0.3). The starting reference was `054826d0f6fa78e3c3275a3182390461da0bd276`. The repository-root `folio/` is a separate, ignored checkout. Pull upstream there independently. Shelf builds from tracked sources in `src/features/pdfs/` and textures in `public/folio/assets/`, without the checkout.

After pulling, compare changes from the last reviewed revision, then update this reference and the [credits](../THIRD_PARTY_NOTICES.md) when the port is verified.

```bash
base=d973579d2fd72b6234d0f2ff2da7f64c4da2af53
git -C folio status -sb
git -C folio log --oneline "$base"..HEAD
git -C folio diff --stat "$base"..HEAD -- js assets desktop/releases
git check-ignore -v folio/
```

Review upstream modules individually. Preserve Shelf's RTL coordinate reflection, warm desk lamp, private ink, live room canvas lifecycle and authenticated PDF.js range transport. The open reader uses Folio's page materials and turn physics. Shelf handles page loading, GPU texture lifetimes and visible crops through 600% zoom. PDF.js can paint in a renderer worker on supported browsers. Shelf handles EPUB text in its own document adapter.

Run `npm run check:api`, `npm run typecheck`, `npm test`, `go test ./internal/pdfs`, `npm run build`, `npm run test:reader-contrast`, `npm run test:reader-mobile` and `node --test tests/folio-idle.browser.mjs`. Set `CHROME_BIN` if Chromium is installed outside the usual paths.
