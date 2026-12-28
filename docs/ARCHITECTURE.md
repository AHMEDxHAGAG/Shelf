# How Shelf works

[Back to Shelf](../README.md) · [Run a copy](SELF-HOSTING.md) · [Design decisions](DECISIONS.md)

## From sign-in to a page turn

1. **Enter the library.** The browser sends sign-in requests to the Go API on the same origin. The proxy forwards them to Neon Auth. After Google sign-in the API verifies the session and syncs the reader’s profile.
2. **Open a space.** The API checks membership and permissions before returning the catalog. The [3D room](LIVE-LIBRARY.md) and the accessible catalog use the same book records. Presence lets other members see who is in the room.
3. **Pick an edition.** Each edition has its own chapter identifiers and may have an attached PDF. The [reader](PDF-READER.md) fetches page data through authorized requests. PDF.js renders the pages for the flat view and the turning book.
4. **Resume later.** Shelf stores the current page per member and PDF. Other space members can see that position. Personal bookmarks, page annotations and private notes stay with the reader. The room whiteboard is shared.

## Components

| Layer | Implementation |
| --- | --- |
| **Frontend** | React 19 + Vite CSR SPA (`dist/`), TypeScript, Tailwind CSS v4, `motion/react` |
| **API** | Single Go REST API catch-all (`api/index.go`) routed before static/SPA fallback via `vercel.json` |
| **Database** | Neon PostgreSQL (`shelf` schema) with embedded versioned SQL migrations (`db/migrations/*.{up,down}.sql`) |
| **Auth** | Neon Auth (Google-only) proxied same-origin at `/api/auth/*`; Go verifies `EdDSA` JWTs against cached JWKS (`iss`/`aud` origin-only) and syncs profiles via `POST /api/v1/me/sync` |
| **Cover Storage** | Vercel Blob (public-by-URL store) uploaded via Go direct `PUT` in `internal/covers` with image validation, re-encoding (`<500 KB` JPEG), SSRF-safe provider downloads, a Postgres admission budget, and a durable Blob cleanup queue |
| **Book Metadata** | Open Library primary (`provider_cache` + Postgres `provider_gate` at ~3 req/s) with optional keyed Google Books fallback |
| **API Contract** | OpenAPI 3.1.0 (`docs/openapi.yaml`) generating a read-only TypeScript client in `src/api/generated/schema.d.ts` |

## Data and access

Owners control membership and [Drive storage](GOOGLE-DRIVE.md). The server checks capabilities for operations such as adding books and sending invitations. A database constraint keeps at least one active owner per space.

- **Book deduplication & trash:** Go normalizes titles, authors, and ISBN-10/13 identifiers; PostgreSQL partial unique indexes prevent duplicate active Open Library works and ISBNs while supporting digest-guarded confirmation for intentional title-only duplicates, soft-delete, and safe restore.
- **Multi-edition chapters:** Each book holds one or more editions with stable chapter UUIDs. Members track progress on their selected edition; switching editions or editing a table of contents never corrupts prior checks.

See the [API contract](openapi.yaml), [schema migrations](../db/migrations/) and [reader checks](READER-CHECKS.md).
