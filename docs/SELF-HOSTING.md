# Run your own Shelf

[Back to Shelf](../README.md) · [Architecture](ARCHITECTURE.md) · [Contributing](../CONTRIBUTING.md)

Start with a separate database and Google sign-in for your own installation. You can run the frontend tests before connecting any services. Configure [Google Drive](GOOGLE-DRIVE.md) or [private object storage](PDF-READER.md) for PDFs. Public cover storage is separate.

## Local Setup

### Prerequisites

- **Go 1.25+** (`go.mod` targets `go 1.25.0`)
- **Node.js 26+** (`package.json` `engines` also permits `^22.12.0 || ^24.0.0 || >=26.0.0`)
- **PostgreSQL 18+** or a **Neon** database branch (plus a matching Neon Auth branch for end-to-end sign-in)

### 1. Install Dependencies & Environment Template

```sh
npm ci
cp .env.example .env.local
```

Populate `.env.local` with your branch credentials and settings (see the [Environment Variables](#environment-variables) table below). The Go commands read process environment variables directly and do **not** auto-load `.env.local`, so export them into your shell (for example, `set -a && . ./.env.local && set +a`).

### 2. Run Database Migrations

`cmd/migrate` applies embedded SQL migrations inside a single advisory-locked transaction, preferring `DATABASE_URL_DIRECT` and falling back to `DATABASE_URL`.

```sh
# Apply pending migrations
go run ./cmd/migrate -dir up

# Rehearse only the latest migration on an isolated preview database
go run ./cmd/migrate -dir down -version 0029_pdf_positions
go run ./cmd/migrate -dir down -version 0028_whiteboard
go run ./cmd/migrate -dir up -version 0028_whiteboard
go run ./cmd/migrate -dir up -version 0029_pdf_positions
```

`0001_shelf` creates the core schema. `0002_cover_attempts` adds the shared admission and cleanup ledger for both cover endpoints. `0003_reader_portfolio` adds reader portfolio columns and public handle lookup. `0004_reading_page` adds current chapter page bookmarking. `0005_profile_identity` adds custom display names and 96 KB DB-stored profile avatars served via `/api/v1/avatars/{avatarId}`. `0006_indexes_and_handle_fix` adds missing foreign-key/maintenance indexes, updates `trash_order` with `id DESC`, and tightens the handle `CHECK` constraint to 3–40 characters. Apply all migrations through `0026_shelf_order` for multiplayer, study features, radio and manual book ordering. Omitting `-version` from a down migration rolls back every applied version. `0027_room_stream` records the broadcasting session for live room audio. `0028_whiteboard` stores shared room drawings. Apply `0029_pdf_positions` before deploying the PDF reader API. It stores the last physical page per member and PDF. Active members can see one another’s page numbers within the space. Bookmarks and annotations remain private.

If Google sign-in completes but `POST /api/v1/me/sync` returns `500`, check that the matching database branch has all pending migrations applied. Profile sync requires the `custom_display_name` and `avatar_id` columns introduced by `0005_profile_identity`. Apply pending migrations with the command above before deploying the API; repeat this for each environment's database branch. Applied versions are recorded in `public.shelf_schema_migrations`.

### 3. Start Local Dev Servers

Run the Go API server and the Vite dev server in separate terminals. Vite proxies `/api` requests to `http://127.0.0.1:8080`.

```sh
# Terminal 1: Go API server (listens on :8080)
go run ./cmd/dev

# Terminal 2: Vite frontend dev server (http://localhost:5173)
npm run dev
```

### 4. Regenerate the OpenAPI TypeScript Client

After editing `docs/openapi.yaml`, regenerate the typed client and confirm zero drift:

```sh
npm run gen:api
npm run check:api
```

Treat `src/api/generated/` as read-only in feature work.

### 5. Run Tests & Checks

```sh
go vet ./...
go test -race -p 1 ./...
npm run check:api
npm run typecheck
npm test
npm run build
```

Use five **empty local PostgreSQL databases** for the Go integration suites (each skips if unset); `-p 1` avoids collisions because `internal/app`, `internal/progress`, and `internal/portfolio` share `SHELF_TEST_DATABASE_URL`:

- `SHELF_TEST_DATABASE_URL` (`internal/app`, `internal/progress`, `internal/portfolio`)
- `SHELF_TEST_COVERS_DATABASE_URL` (`internal/covers`)
- `SHELF_TEST_PROVIDERS_DATABASE_URL` (`internal/providers`)
- `SHELF_TEST_MAINTENANCE_DATABASE_URL` (`cmd/maintenance`)
- `SHELF_TEST_PDFS_DATABASE_URL` (`internal/pdfs`)

### 6. Orphan Cover Cleanup & Optional Trash Retention

Run maintenance to retry Blob deletion for expired cover upload intents, retire staged covers that have been unattached for more than 24 hours, and clean up covers orphaned by permanently deleted books. Books remaining in trash still hold their cover references unless `TRASH_RETENTION_DAYS` is explicitly enabled (`1`–`36500`; unset or `0` disables automatic trash purge). Failed deletions remain queued for the next run.

```sh
go run ./cmd/maintenance
```

Requires `DATABASE_URL` (or `DATABASE_URL_DIRECT`), `BLOB_READ_WRITE_TOKEN`, and `BLOB_PUBLIC_HOST` (if pinned).

## Environment Variables

Configure these in **Vercel Project Settings** (scoped separately for Preview vs. Production) and export locally for development. Never commit real secrets, tokens, or connection strings.

| Variable | Local | Vercel Preview | Vercel Production | Requirement | Description |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | Yes | Yes (branch pooled URL) | Yes (main pooled URL) | **Required** | Pooled PostgreSQL runtime connection string with DML access to schema `shelf`. |
| `DATABASE_URL_DIRECT` | Yes | Migrations / CI | Migrations / CI | Optional (preferred for migrations) | Direct PostgreSQL connection string with DDL privileges used by `cmd/migrate` (falls back to `DATABASE_URL` if blank). |
| `NEON_AUTH_BASE_URL` | Yes | Yes (branch Auth URL) | Yes (main Auth URL) | **Required** | Full HTTPS Neon Auth base URL including its base path. Origin-only `iss` and `aud` JWT checks and JWKS discovery are derived from it. |
| `ALLOWED_ORIGINS` | Yes | Yes (exact preview origin) | Yes (exact prod origin) | **Required** | Comma-separated exact HTTPS origins (or HTTP loopback origins such as `http://localhost:5173`) accepted by the `/api/auth/*` reverse proxy (`internal/auth/proxy.go`). No wildcards. |
| `BLOB_READ_WRITE_TOKEN` | Optional | Yes (preview store) | Yes (prod store) | Required for covers & maintenance | Server-only read/write token for the public Vercel Blob cover store. |
| `BLOB_PUBLIC_HOST` | Optional | Recommended | Recommended | Optional | Expected `*.public.blob.vercel-storage.com` hostname used to validate Blob responses in `internal/covers`. |
| `PDF_STORAGE_BUCKET` | Optional | Optional (private bucket) | Optional (private bucket) | Required for private PDFs | Dedicated private S3-compatible bucket for user-uploaded PDFs (public access blocked; never reuse Vercel Blob). |
| `PDF_STORAGE_REGION` | Optional | Optional | Optional | Required for private PDFs | Region for the private PDF S3-compatible bucket. |
| `PDF_STORAGE_ENDPOINT` | Optional | Optional | Optional | Optional | Optional HTTPS origin for S3-compatible providers (leave blank for AWS S3). |
| `PDF_STORAGE_ACCESS_KEY_ID` | Optional | Optional | Optional | Required for private PDFs | Scoped access key ID for `pdfs/*` object operations in the private PDF bucket. |
| `PDF_STORAGE_SECRET_ACCESS_KEY` | Optional | Optional | Optional | Required for private PDFs | Scoped secret access key for the private PDF bucket. |
| `OPENLIBRARY_CONTACT_EMAIL` | Recommended | Recommended | Recommended | Recommended | Contact email or URL sent in the Open Library `User-Agent` header. |
| `GOOGLE_BOOKS_API_KEY` | Optional | Optional | Optional | Optional | Enables Google Books fallback lookups when Open Library lacks metadata or covers. Leave empty to disable Google Books entirely. |
| `TRASH_RETENTION_DAYS` | Optional | Optional | Optional | Disabled by default | Opt-in trash retention TTL in days for `cmd/maintenance` (`1`–`36500`). Unset or `0` disables automatic purging of soft-deleted books. |
| `LINEAR_API_KEY` | Optional | Optional | Optional | Required for in-app feedback | Server-only Linear API key used by `POST /api/v1/feedback`. When unset, the endpoint returns `503` (`temporarily_unavailable`). |
| `LINEAR_TEAM_ID` | Optional | Optional | Optional | Required for in-app feedback | Target Linear team UUID receiving reader bug reports, feature requests, and UX feedback. |
| `LINEAR_FEEDBACK_STATE_ID` | Optional | Optional | Optional | Optional | Optional Linear workflow state UUID for newly created feedback issues (uses team default when blank). |
| `LINEAR_LABEL_BUG_ID` | Optional | Optional | Optional | Optional | Optional override UUID for the `Bug` label (otherwise resolved and cached by name). |
| `LINEAR_LABEL_FEATURE_ID` | Optional | Optional | Optional | Optional | Optional override UUID for the `Feature` label (otherwise resolved and cached by name). |
| `LINEAR_LABEL_IMPROVEMENT_ID` | Optional | Optional | Optional | Optional | Optional override UUID for the `Improvement` label (otherwise resolved and cached by name). |
| `PORT` | Optional | Managed by Vercel | Managed by Vercel | Optional | Port or `:port` read by `cmd/dev/main.go` (defaults to `:8080`). |

## Deployment Guide

### 1. Neon Project & Branching

1. Create a Neon project with a `main` (production) branch and a `preview-dev` branch.
2. Apply migrations to a non-production branch first using `DATABASE_URL_DIRECT`:
   ```sh
   go run ./cmd/migrate -dir up
   ```
3. Verify schema rollback/re-apply on an empty branch before promoting migrations to `main`. Never roll back schema migrations over live user data.
4. Provide pooled `DATABASE_URL` to the Vercel runtime (DML-only app role where provisioned).

### 2. Neon Auth (Google-Only)

1. Enable Neon Auth on each matching branch and **disable email/password authentication** so only Google sign-in is enabled.
2. For **Production**, configure custom Google OAuth credentials with the exact authorized redirect URI:
   ```text
   {NEON_AUTH_BASE_URL}/callback/google
   ```
3. Add **exact** trusted origins to Neon Auth (matching `ALLOWED_ORIGINS`). **Do not add wildcard `https://*.vercel.app`** — that trusts unrelated Vercel deployments. Add specific preview URLs or use a dedicated custom preview domain.
4. Verify sign-in, refresh, and sign-out on real iPhone Safari (including Private Browsing) against the deployed preview proxy (`/api/auth/*`).

### 3. Vercel Hobby Project & Blob Store

1. Import the repository into a Vercel Hobby project. `vercel.json` builds `dist/` with Vite (`npm run build`) and rewrites `/api/*` to the single Go serverless function (`/api/index`) before the SPA fallback (`/index.html`).
2. Create a Vercel Blob store for covers with **public-by-URL** access (Blob access mode is immutable after store creation).
3. Configure environment variables separately for **Preview** and **Production** (pointing each environment at its matching Neon database branch, Neon Auth URL, exact `ALLOWED_ORIGINS`, and Blob store token/host).
4. After deploying a preview, smoke-test `/api/v1/health`, sign-in, book creation, shelf `304` ETag revalidation, and one cover upload/delete. Keep the previous production deployment available for instant rollback.

## Changing domains

1. Set the exact HTTPS origin in ALLOWED_ORIGINS and in the matching Neon Auth trusted domains. Use the scheme and host without a trailing slash. Keep the Neon Google callback above.
2. For Drive, update DRIVE_ORIGIN in Vercel and GitHub Actions. Add the JavaScript origin and the exact redirect URI ending in /drive-return.html to the Drive web client in Google Cloud. Check storage CORS if you use direct uploads.
3. Update the social preview URL in index.html and the host on both policy pages. Review those policies for your installation.
4. Follow [the deployment guide](RELEASING.md). Environment changes require a new deployment. Test sign-in, sign-out, Drive connection and a small PDF upload. Remove retired origins from all allowlists.

## Operations

- **Vercel request/response body limit:** 4.5 MB hard cap (Shelf enforces a 3 MiB JSON limit, `<500 KB` JPEG cover staging cap, and 5 MiB provider cover download cap).
- **Shelf sync polling:** Visible active spaces poll `GET /api/v1/spaces/{spaceId}/shelf` every ~15 s using weak ETags (`304 Not Modified` skips aggregate queries when unchanged).

Review [session and invitation handling](DECISIONS.md#adr-013-phase-5-session-binding-cover-admission-and-invite-lifecycle). Check that cookies and tokens stay out of application logs.

## Private PDFs

Active space members can open PDFs uploaded before they joined. Removing membership blocks subsequent reads.

For the object storage backend, configure private storage using [the PDF setup guide](PDF-READER.md). Uploads and content requests return HTTP 503 without it.

## Third-Party Notices

See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for license texts and attribution for adapted bookshelf references and bundled frontend dependencies.

### Platform administration

After applying `0038_platform_admin_panel`, verify the initial administrators' profile IDs in your database. In a trusted shell with `DATABASE_URL_DIRECT` set, run `go run ./cmd/adminbootstrap -ids '<profile-id>' -dry-run`. Review the IDs before repeating without `-dry-run`. This command also accepts `PLATFORM_ADMIN_BOOTSTRAP_IDS`. Only the CLI uses that variable, so restarting the service cannot restore a revoked grant. Each grant creates an audit record. Keep at least one active super-admin.

Use `/admin` for the audit log, account suspension, space archival and storage cleanup. Archiving hides a space and disconnects readers. Restoring it preserves membership. Pausing public spaces stops discovery, publication and new public joins while existing members retain access to their libraries.
