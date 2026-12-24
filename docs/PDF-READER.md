# Private PDF reader implementation

Tracks [Shelf issue #54](https://github.com/AHMEDxHAGAG/Shelf/issues/54).

## Implemented scope

- **Clean-room permissive stack:** Built directly on `three` (MIT) and `pdfjs-dist` v6.5.438 (Apache-2.0); no `proclus381/folio` source, shaders, textures, fonts, or assets are copied or vendored.
- **Relational schema (`db/migrations/0007_edition_pdfs.{up,down}.sql`):**
  - `shelf.pdf_upload_attempts` durable upload & cleanup ledger (outlives edition/book deletion so object keys remain available for retry).
  - `shelf.edition_pdfs` private attachment table with a composite foreign key to `shelf.pdf_upload_attempts(id, space_id, book_id, edition_id, uploaded_by, storage_key, sha256, byte_size, original_filename, legal_attested_at)` guaranteeing relational consistency between each attachment and its attempt scope/uploader.
  - `shelf.edition_pdf_cleanup` trigger queues retired or deleted attachments into `cleanup_needed` without performing storage HTTP calls inside DB transactions.
- **Dedicated private S3/R2 storage boundary (`internal/pdfs/storage.go`):**
  - Configured exclusively via `PDF_STORAGE_BUCKET`, `PDF_STORAGE_REGION`, `PDF_STORAGE_ENDPOINT`, `PDF_STORAGE_ACCESS_KEY_ID`, and `PDF_STORAGE_SECRET_ACCESS_KEY`. Never reads or falls back to `BLOB_READ_WRITE_TOKEN` / `BLOB_PUBLIC_HOST`.
  - Presigned PUTs expire in 5 minutes, require `If-None-Match: *`, bind exact `Content-Length` and SHA-256 checksum, and use server-generated UUID object keys only.
  - Upload verification checks `HEAD` (size, SHA-256, `application/pdf`, ETag) and a 5-byte `Range: bytes=0-4` read pinned with `If-Match: ETag` confirming `%PDF-`, strictly outside DB transactions.
- **Membership-gated HTTP lifecycle & single-ledger quotas (`internal/pdfs/handlers.go`, `internal/pdfs/repository.go`, `internal/policy/routes.go`, `docs/openapi.yaml`):**
  - `GET /api/v1/spaces/{spaceId}/books/{bookId}/editions/{editionId}/pdf` (`M`): returns private PDF metadata with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`. Never exposed on public portfolios (`/u/{handle}`).
  - `POST .../pdf/upload-intent` (`A|E`): enforces mandatory `legal_attestation: true`, 50 MiB ceiling, filename/SHA-256 validation, advisory-locked per-user rate/concurrency limits, and single-ledger physical byte quotas (500 MiB/space, 1 GiB/user across `pending`, `committed`, and `cleanup_needed` rows — one reservation per physical object, no double-counting of retiring attachments).
  - `POST .../pdf/complete` (`A|E`): verifies uploaded object outside DB transactions, then atomically rechecks physical quota (retaining any replaced object's bytes until cleaned), retires any replaced edition PDF, and commits the new attachment inside `WithSpaceLock`.
  - `GET .../pdf/content?pdf_id={uuid}` (`M`): **Immediate membership revocation + Vercel 4.5 MB cap + replacement identity pinning** — every HTTP Range request authenticates the Bearer JWT, rechecks active space membership (`policy.Membership`), verifies the live `EditionPDF.ID` matches `pdf_id` (returning `409 stale_version` if replaced mid-read), returns `X-Shelf-Pdf-Id`, and streams a bounded chunk (`MaxDeliveryChunkBytes = 2 MiB`, well below Vercel's 4.5 MB cap) pinned to the verified ETag (`If-Match`) from private S3.
  - `DELETE .../pdf` (`(M & uploader) | E | D | O`): retires the attachment immediately and queues async storage deletion.
- **Maintenance cleanup (`internal/pdfs/cleanup.go`, `cmd/maintenance/main.go`):**
  - Reconciles expired `pending` and `cleanup_needed` attempts outside DB transactions.
  - Enforces `expires_at + CleanupGrace` (10 minutes) before deleting retiring rows and marking attempts `cleaned`, preventing late PUTs from resurrecting cleaned objects. Failed deletes retain keys and byte reservations for retry.
- **Frontend private upload & lazy 3D/2D reader (`src/features/pdfs/`):**
  - `PrivatePdfPanel` integrated into `BookDetailDialog` with mandatory legal-rights attestation checkbox, client-side `%PDF-` / 50 MiB / SHA-256 validation, lazy PDF.js page-count detection (with `finally` task cleanup and abort on edition/account change), and replace/delete controls.
  - `PrivatePdfReaderModal` strictly lazy-loaded via `React.lazy`:
    - Uses `pdfjs-dist` v6.5.438 (which permanently removed `eval()` font/function compilation) with `enableXfa: false`, `disableAutoFetch: true`, `disableStream: true`, `useSystemFonts: false`, and self-hosted worker, `cmaps/`, `standard_fonts/`, and `wasm/` emitted under `/pdfjs/`.
    - Custom bounded `PDFDataRangeTransport` (`rangeTransport.ts`) splits large ranges (>2 MiB) into bounded sub-requests with capped concurrency, validates exact `Content-Range`, byte length, and `X-Shelf-Pdf-Id`, and purges doc/Three.js/canvas resources immediately on access revocation or replacement.
    - Three.js curved two-page open-book 3D view with daylight/lamp/candle/dark lighting presets and automatic 2D canvas fallback for `prefers-reduced-motion` or unavailable WebGL; serialized/cancellable PDF.js render tasks with capped canvas dimensions (`<= 2048px` per side, `<= 4M` pixels); debounced/deduplicated Shelf page bookmark sync; modal focus trap/restoration and `Escape` isolation.

## Storage deployment requirements

Configure a dedicated private S3-compatible bucket with public access blocked, no public domain/website, and a narrowly scoped service credential for `GetObject`, `PutObject`, `DeleteObject` on `pdfs/*`. Do not reuse the public cover Blob store.

Use exact frontend origins in bucket CORS for browser direct PUT uploads: allow `PUT`, allow headers returned by signing plus `Content-Type`, `If-None-Match`, `x-amz-checksum-sha256`, `Cache-Control`, and expose `ETag`.

## Remaining work & operational prerequisites

1. **Provision private S3/R2 bucket** and verify live provider compatibility for conditional PUT (`If-None-Match: *`), SHA-256 checksum on HEAD, and ETag-conditioned Range GET (`If-Match`).
2. **PostgreSQL 18 CI verification:** `0007_edition_pdfs` up/down/up migration rehearsal and real `pgStore` + `CleanExpired` integration tests (`SHELF_TEST_PDFS_DATABASE_URL`) run in GitHub Actions PostgreSQL 18 CI (`go test -race -p 1 ./...`). Local PostgreSQL execution remains skipped when no local `postgres` binary is installed.
3. **Interactive 3D page-turn physics & Phase 3 follow-ups** from issue #54: drag-from-margin page-turn physics/gestures, personal ink/highlight annotations (`shelf.pdf_annotations`), full-text in-book search, reading loupe, PDF outline → Shelf chapter import, and annotated PDF export via `pdf-lib`.
