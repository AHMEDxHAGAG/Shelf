# Shelf — Engineering Plan (Phase 2)

> **Status:** Phase 5 security remediation is implemented. Migrations `0001_shelf` through `0006_indexes_and_handle_fix` cover core schema, cover admission/cleanup ledger (`0002`), reader portfolios (`0003`), chapter page bookmarking (`0004`), custom display names and 96 KB DB-stored profile avatars (`0005`), and missing indexes plus the 3–40 char handle constraint (`0006`).
>
> **Companion docs:** [DECISIONS.md](./DECISIONS.md) (ADR-001 to ADR-013) · `docs/openapi.yaml` (OpenAPI 3.1.0 contract, created by Sol).

---

## 1. Product Scope & Defaults

Shelf is a shared, social 3D bookshelf web app where friends organize reading spaces, add books with editions and chapters, and track personal chapter-level reading progress.

### Core Model
- **One book = one work in a space.** A book owns one or more editions; each edition holds its own chapter list.
- **Personal edition selection:** Each member selects at most one edition per book (`tracking` row). Switching editions preserves prior `chapter_checks` so switching back restores them automatically.
- **Authoritative backend:** The Go REST API owns authorization, identity matching, TOC parsing, cover validation, and progress calculations. PostgreSQL enforces structural integrity across concurrent Vercel instances.
- **Target scale:** 100+ books per space on desktop and mid-range mobile phones, including iPhone Safari.

### Hosting & Zero-Spend Cloud Targets
New projects only — do **not** touch existing projects in either account.

| Platform | Target Account / Team | Plan | Key Quotas (Hard-Capped, $0 Spend) |
| --- | --- | --- | --- |
| **Neon Postgres + Auth** | Org `org-winter-sound-00354914` ("Ahmed") | `free` (3 / 100 projects used) | 10 branches/project (`main` + `dev`), 100 CU-hrs/project/mo, 1 GB Postgres/project (20 GB total), 5 GB egress/project/mo, 6 hr restore history, 60k MAU Better Auth |
| **Vercel Hosting + Blob** | Team `team_gpDv8cLtQ0Oppphx91PPwkcn` (`ahmedheagag23-2773's projects`) | `hobby` (non-commercial) | Fluid Compute 300 s max duration (1 vCPU / 2 GB RAM), 4.5 MB req/res body, 250 MB uncompressed function; Blob: 1 GB storage, 10k simple ops, 2k advanced ops, 10 GB transfer |

### Proposed Product Defaults (Ship Unless Owner Overrides)
- Invite joins default to **Reader** (`can_track_progress` only) to prevent delegated privilege escalation.
- Invite links default to **1 use** and **72 hours** expiry (configurable 1–100 uses, 1–720 hours).
- Rejoining a space after leaving/removal resets flags to **Reader** and resumes prior personal progress history.
- Restoring a soft-deleted book never auto-merges rows.
- No edition deletion and no irreversible space deletion or hard trash purge in v1.
- Progress percentage is `floor(100 * done / total)` (`null` for zero chapters, rendered as `"No chapters yet"`). Only exact completion reaches `100%`. Absent tracking row renders as `"Not tracking"`.

---

## 2. Reference Codebase Reuse Plan

All four reference directories live untracked in `/home/ahmed/Projects/Shelf`. Keep them **strictly untouched** and root-anchored in `.gitignore` and `.vercelignore`, excluded from Vite, tests, formatting, Go discovery, and deployment packaging. Never stage them.

| Directory (Exact Disk Name) | Classification | License | What to Adapt / Use |
| --- | --- | --- | --- |
| `/beui-bookshelf/` | **Adapt** | Docs frontmatter specifies `license: "MIT"` (`https://beui.dev/components/motion/bookshelf.md`); no local `LICENSE` file in folder — verify `switch.tsx` & `lib/sounds/*` and record attribution in `THIRD_PARTY_NOTICES.md` | React 19 + TS + `motion/react` CSS 3D book transforms, flat hit-test `<button>` pattern, `useHoverCapable()` touch gating, `useReducedMotion()` flat fallback, keyboard nav (`Arrows`/`Home`/`End`/`Escape`), and optional opt-in procedural Web Audio (`lib/audio`). Fix single-row `fit` shrinking and eager `<img>` loading. |
| `/vanilla-javascript-and-css-library/` | **Adapt** | MIT (`LICENSE.txt`, Shirin Manzari) | Multi-row shelf layout, native touch horizontal scroll (`pointer: coarse`), RTL/Arabic spine rules (`dir="rtl"`, `text-orientation: sideways`), leaning-book spacing math, CSS `repeating-linear-gradient` page edges, and native `<dialog>` 3D preview modal with focus restoration. Avoid desktop row cloning (`setupLoop()`). |
| `/3d-book-browsing/` | **Inspiration only** | MIT (`LICENSE.txt`, Yii-Jen Deng / fork of `jkantner`) | Visual reference for hinged cover-flip spread and repeating-gradient page edges. Do not copy radio-input state machine, hardcoded coordinates, or broken asset markup. |
| `/3d-book-browsing v2/` | **Inspiration only** | MIT (`LICENSE.txt`, #Om Gupta / fork of `jkantner`) | Visual reference for wooden bookcase frame and `-135deg` cover peek. Note the **space** in the directory name. Do not copy fixed-pixel SCSS/radio markup. |

Copy only reviewed snippets into owned source files and retain all required copyright/MIT notices in `THIRD_PARTY_NOTICES.md`.

---

## 3. PostgreSQL Data Model

Use a dedicated `shelf` schema, pooled Neon connection URL for runtime, and direct migration URL for versioned SQL in `db/migrations/`. Runtime role receives DML privileges only on app tables. Use UTC `timestamptz`, random UUIDs, explicit transactions, and parameterized SQL with schema-qualified names.

The cyclic `spaces.owner_witness` ↔ `members` foreign key is intentional and guarantees every space retains at least one active owner at commit time.

```sql
CREATE SCHEMA shelf;
SET search_path = shelf, pg_catalog;

CREATE TABLE profiles (
  id text PRIMARY KEY,
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  avatar_url text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  owner_witness text NOT NULL,
  witness_flag boolean GENERATED ALWAYS AS (true) STORED,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE members (
  space_id uuid NOT NULL REFERENCES spaces(id),
  user_id text NOT NULL REFERENCES profiles(id),
  is_owner boolean NOT NULL DEFAULT false,
  can_add_books boolean NOT NULL DEFAULT false,
  can_edit_books boolean NOT NULL DEFAULT false,
  can_delete_books boolean NOT NULL DEFAULT false,
  can_invite boolean NOT NULL DEFAULT false,
  can_track_progress boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (space_id,user_id),
  UNIQUE (space_id,user_id,is_owner),
  CHECK (NOT is_owner OR (left_at IS NULL AND can_add_books AND can_edit_books
    AND can_delete_books AND can_invite AND can_track_progress))
);
ALTER TABLE spaces ADD CONSTRAINT active_owner
  FOREIGN KEY (id,owner_witness,witness_flag)
  REFERENCES members(space_id,user_id,is_owner) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX my_spaces ON members(user_id,space_id) WHERE left_at IS NULL;

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id),
  creator text NOT NULL,
  token_hash bytea UNIQUE NOT NULL CHECK (octet_length(token_hash)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  max_uses integer NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  uses integer NOT NULL DEFAULT 0 CHECK (uses BETWEEN 0 AND max_uses),
  FOREIGN KEY (space_id,creator) REFERENCES members(space_id,user_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '720 hours')
);
CREATE INDEX invite_list ON invites(space_id,created_at DESC);

CREATE TABLE covers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  uploader text NOT NULL,
  blob_path text UNIQUE NOT NULL,
  public_url text UNIQUE NOT NULL,
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/webp')),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 499999),
  created_at timestamptz NOT NULL DEFAULT now(),
  retiring_at timestamptz,
  UNIQUE (space_id,id),
  FOREIGN KEY (space_id,uploader) REFERENCES members(space_id,user_id)
);
CREATE TABLE books (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  author text NOT NULL CHECK (length(trim(author)) BETWEEN 1 AND 300),
  norm_title text COLLATE "C" NOT NULL CHECK (length(norm_title) BETWEEN 1 AND 300),
  norm_author text COLLATE "C" NOT NULL CHECK (length(norm_author) BETWEEN 1 AND 300),
  distinct_slot uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  ol_work_id text CHECK (ol_work_id ~ '^OL[0-9]+W$'),
  description text CHECK (length(description)<=10000),
  cover_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1,
  deleted_at timestamptz,
  deleted_by text,
  active boolean GENERATED ALWAYS AS (deleted_at IS NULL) STORED,
  UNIQUE (space_id,id),
  UNIQUE (space_id,id,active),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  CHECK (distinct_slot='00000000-0000-0000-0000-000000000000' OR distinct_slot=id),
  FOREIGN KEY (space_id,created_by) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,deleted_by) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,cover_id) REFERENCES covers(space_id,id)
);
CREATE UNIQUE INDEX live_work ON books(space_id,ol_work_id)
  WHERE active AND ol_work_id IS NOT NULL;
CREATE UNIQUE INDEX live_name ON books(space_id,norm_title,norm_author,distinct_slot)
  WHERE active;
CREATE INDEX shelf_order ON books(space_id,created_at,id) WHERE active;
CREATE INDEX trash_order ON books(space_id,deleted_at DESC) WHERE NOT active;

CREATE TABLE editions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL,
  book_id uuid NOT NULL,
  book_active boolean NOT NULL DEFAULT true,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 200),
  isbn13 text CHECK (isbn13 ~ '^97[89][0-9]{10}$'),
  ol_edition_id text CHECK (ol_edition_id ~ '^OL[0-9]+M$'),
  pages integer CHECK (pages BETWEEN 1 AND 100000),
  toc_source text NOT NULL CHECK (toc_source IN ('ol','paste','manual')),
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (space_id,book_id,id),
  FOREIGN KEY (space_id,book_id,book_active)
    REFERENCES books(space_id,id,active) ON UPDATE CASCADE
);
CREATE UNIQUE INDEX live_isbn ON editions(space_id,isbn13)
  WHERE book_active AND isbn13 IS NOT NULL;
CREATE UNIQUE INDEX live_edition ON editions(space_id,ol_edition_id)
  WHERE book_active AND ol_edition_id IS NOT NULL;
CREATE TABLE chapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL REFERENCES editions(id),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
  position integer NOT NULL CHECK (position>=0),
  retired_at timestamptz,
  UNIQUE (edition_id,id)
);
CREATE UNIQUE INDEX current_order ON chapters(edition_id,position) WHERE retired_at IS NULL;
CREATE TABLE tracking (
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id,user_id,book_id),
  FOREIGN KEY (space_id,user_id) REFERENCES members(space_id,user_id),
  FOREIGN KEY (space_id,book_id,edition_id) REFERENCES editions(space_id,book_id,id)
);
CREATE INDEX readers ON tracking(space_id,book_id,edition_id);
CREATE TABLE chapter_checks (
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  book_id uuid NOT NULL,
  edition_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id,user_id,book_id,edition_id,chapter_id),
  FOREIGN KEY (space_id,user_id,book_id) REFERENCES tracking(space_id,user_id,book_id),
  FOREIGN KEY (space_id,book_id,edition_id) REFERENCES editions(space_id,book_id,id),
  FOREIGN KEY (edition_id,chapter_id) REFERENCES chapters(edition_id,id)
);
CREATE INDEX checks_by_chapter ON chapter_checks(edition_id,chapter_id);
CREATE TABLE provider_cache (
  provider text NOT NULL CHECK (provider IN ('ol','google')),
  cache_key text NOT NULL,
  status smallint NOT NULL CHECK (status IN (200,404)),
  payload jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (provider,cache_key),
  CHECK (expires_at>fetched_at)
);
CREATE INDEX cache_expiry ON provider_cache(expires_at);
CREATE TABLE provider_gate (
  provider text PRIMARY KEY,
  next_at timestamptz NOT NULL
);
```

### Transaction, Lifecycle & Progress Invariants
- **Profiles** key on verified auth subject strings — never join on email.
- **Space creation** inserts the space and its first all-true owner in one deferred transaction.
- **Concurrency:** Every space mutation locks the `spaces` row `FOR UPDATE` first under `READ COMMITTED`, rereads actor membership, locks the target row, and verifies versions. Transactions stay short and free of network calls.
- **Owner invariant:** If the designated `owner_witness` leaves or is demoted, repoint `owner_witness` to another active owner in that transaction or reject with `409 last_owner`. Promote a successor first.
- **Membership leaving/rejoining:** `left_at` hides members and their checks from live summaries. Rejoining resets flags to Reader and resumes personal history. Revoke outstanding invites when their creator loses `I` or leaves.
- **Revision counter:** Increment `spaces.revision` once per committed visible mutation (including checks and membership changes). Profile display/avatar updates run separately outside shelf ETags.
- **Editions & chapters:** Create at least one edition atomically with a book (manual default if needed). Chapter replacement locks the edition version, validates IDs belong to the current list, rejects repeats, retires omitted rows (`retired_at`), shifts surviving positions above old/new ranges, then assigns dense 0-based positions and generates UUIDs only for additions. Never infer identity by title or array index. Keep checks on retired chapters (excluded from totals), show impact before removing checked chapters, and increment edition + parent book versions.
- **Progress calculation:** Aggregate active chapter counts once per edition. Count a member's checked active chapters only on their selected edition. Return `done`, `total`, and `floor(100 * done / total)` (`null` when `total == 0`). Check writes verify current edition, versions, and active chapter using `INSERT ... ON CONFLICT DO NOTHING` or `DELETE` scoped strictly to the authenticated subject.

---

## 4. Identity, Duplicate & Soft-Delete Protocol

1. **Normalization (Go-only):** Accept one primary author display string (first listed provider author; preserve display spelling). Compute `norm_title` and `norm_author` using Unicode NFKC, full case folding, punctuation/whitespace runs collapsed to one ASCII space, then trim. Preserve digits, accents, subtitles, and articles. Reject empty or overlong keys. Pin normalization dependencies and preflight collisions before future changes. Strip ISBN spaces/hyphens, uppercase `X`, verify ISBN-10 (weighted mod 11) or ISBN-13 (alternating 1/3) checksum, and convert valid ISBN-10 → `978` + first 9 digits + new check digit. Canonicalize Open Library paths to validated uppercase bare IDs (`OL...W`, `OL...M`).
2. **Lookup precedence (under space lock):** Query active `ol_work_id`, then active `isbn13` across all editions, then exact `(norm_title, norm_author)` across **all** `distinct_slot` values (ignoring nulls). Strong identifiers win over title matches. Always check both strong identifiers even on a first hit; if they point to different books or an ISBN contradicts a known work, return `409 identity_conflict` with both candidates. An OL edition collision is an integrity guard resolved by selecting the existing edition or fixing metadata. Never move progress automatically.
3. **Strong matches (`409 duplicate_book`):** Return existing summary, editions, and permitted actions (`track_existing`, etc.). UI shows `"Already on this shelf"` and offers `"Track my progress"` if allowed. Attaching a different edition uses the explicit `POST B/editions` endpoint (`A` or `E`), validating work/ISBN/OL edition consistency. Add-only members cannot alter existing metadata.
4. **Title-only collisions (`409 possible_duplicate`):** Return every candidate and a freshness `digest` over space, normalized identity, sorted candidate IDs, and versions. UI offers track existing or add anyway as distinct. Retry with `confirm_distinct: true` and the same `digest`. Recompute under lock and reject stale digests with fresh candidates. Only a current title-only match sets `distinct_slot = book.id`; otherwise use the zero UUID slot. The digest is a freshness check, never authorization.
5. **Atomic insert & retry:** Insert book and edition in one transaction. On `23505`, roll back, requery winners under a new lock, map known constraint names to the corresponding `409` DTO, and retry once if the winner vanished. Apply the same checks to identity edits (excluding self). Preserve unchanged `distinct_slot`; reset on a new pair unless confirmed.
6. **Trash, soft-delete & restore:**
   - Trash is excluded from active matching. If only deleted matches exist, a deleter (`D`) gets `409 deleted_match` (restore or `create_new_after_delete` with digest). Other adders can create anew without disclosing trash contents.
   - Soft-delete under lock: if any other subject has tracking history (including former members), return `409 confirmation_required` with `{affected_count, digest}` bound to book version and affected tracking versions/subjects. Stamp `deleted_at`/`deleted_by`, retaining all descendants and blobs.
   - Restore rechecks every edition and work against live rows, clears deletion fields atomically, and lets `ON UPDATE CASCADE` on `book_active` reactivate uniqueness indexes. Strong conflicts return `409 restore_conflict` and keep the book in trash. New title-only conflicts require distinct confirmation.

---

## 5. Permission Matrix & Trust Boundaries

### Authorization Matrix
Store effective boolean flags; derive preset labels from exact equality. Only Owners (`O`) modify flags or promote/demote (subject to the `last_owner` invariant). Demotion requires explicit replacement flags. Progress always belongs to the authenticated actor.

| Preset | Add (`A`) | Edit (`E`) | Delete (`D`) | Invite (`I`) | Track (`T`) | Manage (`O`) |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Owner** | yes | yes | yes | yes | yes | yes |
| **Editor** | yes | yes | yes | no | yes | no |
| **Reader** | no | no | no | no | yes | no |
| **Viewer** | no | no | no | no | no | no |

- All v1 calls require an authenticated subject (`U`). Active membership (`M`) is implied by every capability.
- Status rules: `401` invalid credentials · `404` nonmember, wrong parent, hidden book, or missing resource (check membership before disclosing details or evaluating conditional reads) · `403` active member lacking the required grant.
- Deny unregistered operations, reject unknown writable properties, never accept a progress `user_id`, scope every join by space and parent IDs, enforce TLS, bounded bodies, shared-infrastructure IP/subject throttling, redacted logs, and request IDs.

### Auth Proxy, JWT & Profile Sync (Safari ITP Mitigation)
- Route `/api/auth/*` before SPA fallback into the same Go entrypoint (`api/index.go`). Proxy only required upstream paths/verbs under the fixed HTTPS `NEON_AUTH_BASE_URL` (preserving its base path). Reject arbitrary hosts, encoded traversal, slash ambiguity, unsupported providers, and credential flows.
- Validate request `Host` against exact configured deployment origins; ignore client forwarding headers; reconstruct upstream metadata from trusted config. Require matching `Origin` on browser `POST`s; reject cross-site fetches; validate `callbackURL`/error destinations against local approved paths. Keep Better Auth origin, CSRF, state, and PKCE checks enabled. Strip hop-by-hop, unrelated cookies, and caller upstream `Authorization` headers. Disable automatic redirect following; never cache auth responses.
- Forward each `Set-Cookie` individually, strip upstream `Domain`, map paths to the proxy where applicable, retain expiry/deletion, `Secure`, `HttpOnly`, and `SameSite` flags. Keep `__Host-` cookies host-only with `Path=/` and `Secure`. Forward only expected Better Auth cookie names (including chunks).
- **Phase 3 Safari verification gate:** Test real iPhone Safari (and Private Browsing) against `{NEON_AUTH_BASE_URL}/callback/google`. Use managed one-time verifier exchange through the proxy if needed; never put a session JWT in a URL. Treat a missing supported handoff as a release blocker.
- **JWT verification in Go:** `golang-jwt/jwt/v5` + `MicahParks/keyfunc/v3` against fixed `{NEON_AUTH_BASE_URL}/.well-known/jwks.json`. Accept **`EdDSA` only**; require `sub`, `exp`, `iat`; validate **exact origin-only** `iss` and `aud` (`scheme://host`, no path); validate `nbf` when present; reject `banned: true`; bounded skew/lifetime; cache JWKS across warm invocations; rate-limit unknown-`kid` refresh; fail closed. Frontend stores the 15-minute JWT in memory only, refreshes ahead of expiry, retries one `401` via a single shared refresh, and clears caches on sign-out.
- **Profile sync:** On bootstrap (`POST /me/sync`), Go fetches the trusted upstream session using the proxied cookie, asserts subject equality, then syncs `display_name` and `avatar_url` (JWT omits `image`). Allow only validated HTTPS Google avatar hosts; render with `no-referrer` and initials fallback. Never expose email or session metadata to peers.
- **Vercel preview trusted domains:** Never add `https://*.vercel.app` (trusts all Vercel sites). Add exact preview URLs via Neon MCP `add_auth_trusted_domain` or use a custom preview subdomain (`https://*.preview.<domain>`).

### Invites
- Generate 32 bytes via `crypto/rand`, base64url encode, store SHA-256 `token_hash` only.
- Reveal once as `/join#token=...` with referrers and analytics suppressed. Frontend strips the fragment via `replaceState` immediately, keeps it only in tab `sessionStorage` across login, and clears on success, expiry, or cancel. `POST /invites/accept` sends token in JSON body.
- Always join as **Reader**. Under lock (space, then invite), recheck hash, active inviter still holding `I`, `clock_timestamp() < expires_at`, `revoked_at IS NULL`, and `uses < max_uses`. Existing active membership is idempotent (consumes no use, preserves rights).
- Invalid, expired, exhausted, and revoked tokens all return identical `404 invite_unavailable`. Revoke is idempotent and never ejects existing members. Owners manage all invites; other inviters list/revoke only their own.

### Covers & SSRF Protection
- Staged space-scoped asset in `covers`. Require `A` or `E` before processing; recheck after external I/O and enforce the book operation again on attach. Lock cover rows; reject retiring, foreign, or unrelated uploads.
- Browser downsizes via canvas and strips metadata, targeting `<500,000` bytes (`image/jpeg` or `image/webp`).
- Go enforces raw stream cap, verifies magic bytes and declared MIME, inspects dimensions before full decode (max `4096px`/side, `12 MP`), rejects malformed/animated/unsupported inputs, decodes and re-encodes static pixels (`<=1600px`, `<500,000` bytes, flatten alpha for JPEG). Provider downloads apply a 5 MiB input cap and identical validation.
- **SSRF-safe provider cover fetch:** Accept only provider IDs. Build `https://covers.openlibrary.org/b/id/{number}-L.jpg?default=false` or resolve cached Google thumbnail on `books.google.com` / `books.googleusercontent.com` with validated paths. HTTPS port 443 only; no credentials or arbitrary URLs. For OL redirects, allow `archive.org` and label-boundary subdomains on known cover paths only (max 3 redirects, validate every hop). Resolve A/AAAA, reject private/mapped/metadata/loopback/reserved IPs, dial the pinned validated IP preserving TLS SNI, disable ambient proxies/cookies/credentials, cap timeouts (~30 s) and decompressed bytes. Never send Blob credentials to provider downloads.
- **Vercel Blob PUT:** `PUT https://blob.vercel-storage.com/{random-path}` with `Authorization: Bearer <BLOB_READ_WRITE_TOKEN>`, `x-api-version: 13`, `x-content-type`, `x-add-random-suffix: 1`, `x-vercel-blob-access: public`. Verify returned store host/path before DB insert; best-effort cleanup on DB failure. Note `x-api-version: 13` is Vercel's internal SDK protocol — isolate in `internal/covers` and smoke-test live `PUT`/`DELETE` in Phase 3.
- **Orphan cleanup:** `cmd/maintenance` marks unattached covers older than 24 h as `retiring_at`, rechecks references including trash, deletes blob + DB row with retry, and reconciles orphans periodically. Avoid `list` calls on normal requests.

---

## 6. API Summary (`docs/openapi.yaml`)

All routes below are relative to `/api/v1`. Expand `S=/spaces/{spaceId}`, `B=S/books/{bookId}`, `X=B/editions/{editionId}`. JSON uses `snake_case`; timestamps are RFC3339 UTC; bigint `version`/`revision` fields are decimal strings; JSON body limit is `3 MiB`. `DELETE` has no body (`POST B/delete` carries confirmation payload).

| Method & Path | Gate | Input | Success |
| --- | --- | --- | --- |
| `GET /me` | U | – | `Profile` |
| `POST /me/sync` | U + matching session | – | `200 Profile` |
| `GET /spaces` | U | – | `Space[]` |
| `POST /spaces` | U | `{name}` | `201 Space` |
| `GET S` | M | – | `Space` |
| `PATCH S` | O | `{name,revision}` | `Space` |
| `GET S/members` | M | – | `Member[]` |
| `PATCH S/members/{userId}` | O | `{version,is_owner,flags}` | `Member` |
| `DELETE S/members/{userId}` | O | `version` (query) | `204` |
| `POST S/leave` | M | – | `204` |
| `GET S/invites` | I (own) or O | – | `Invite[]` |
| `POST S/invites` | I | `{max_uses?,hours?}` | `201 {invite:Invite,join_url}` |
| `DELETE S/invites/{inviteId}` | I (creator) or O | – | `204` |
| `POST /invites/accept` | U + valid token | `{token}` | `200 Space` |
| `GET S/search` | A or E | `q,cursor?` | `Page<Hit>` |
| `GET S/providers/{provider}/{providerId}` | A or E | `edition_id?` | `Prefill` |
| `POST S/covers/upload` | A or E | raw `image/jpeg` or `image/webp` | `201 Cover` |
| `POST S/covers/copy` | A or E | `{provider,cover_ref}` | `201 Cover` |
| `GET S/shelf` | M | `If-None-Match?` | `Snapshot` or `304` |
| `GET S/books` | M | `cursor?,q?,limit?` | `Page<Card>` |
| `POST S/books` | A | `BookDraft` | `201 Book` |
| `GET B` | M | – | `Book` |
| `PATCH B` | E | `{version,fields:MetadataPatch,decision?}` | `Book` |
| `POST B/delete` | D | `{version,confirmation?}` | `204` |
| `GET S/trash` | D | `cursor?,limit?` | `Page<DeletedCard>` |
| `POST B/restore` | D | `{version,decision?}` | `200 Book` |
| `POST B/editions` | A or E | `EditionDraft` | `201 Edition` |
| `GET X` | M | – | `Edition` |
| `PATCH X` | E | `{version,label?,pages?,isbn13?,ol_edition_id?}` | `Edition` |
| `PUT X/chapters` | E | `{version,toc_source,chapters:ChapterInput[],confirm_removal?}` | `Edition` |
| `GET B/progress` | M | – | `{readers:Reader[],mine:Mine\|null}` |
| `PUT B/progress/me` | T | `{edition_id,version}` | `Mine` |
| `PUT X/chapters/{chapterId}/check` | T | `{checked,version,edition_version}` | `Mine` |

**Auth proxy routes** (under `/api/auth`, server `/api` in OpenAPI): `POST /sign-in/social` (google + approved `callbackURL`), `GET /get-session`, `GET /token`, `POST /sign-out`. Anonymous access allowed only for session discovery and sign-in; OAuth callback stays upstream. Static assets and `/join` landing page are public.

### Key Wire Shapes
```text
Flags = {can_add_books,can_edit_books,can_delete_books,can_invite,can_track_progress}
Profile = {id,display_name,avatar_url|null}
Space = {id,name,revision,my_membership:Member}
Member = {profile:Profile,is_owner,flags:Flags,version,joined_at}
Invite = {id,creator,expires_at,revoked_at|null,max_uses,uses,created_at}
Cover = {id,public_url}
Metadata = {title,author,description|null,ol_work_id|null,cover_id|null}
MetadataPatch = nonempty subset of Metadata
Decision = {confirm_distinct?:boolean,create_new_after_delete?:boolean,digest}
BookDraft = Metadata + {edition:EditionDraft,decision?:Decision}
ChapterInput = {id?:uuid,title}   // no IDs on creation
Chapter = {id,title,position}
EditionDraft = {label,isbn13|null,ol_edition_id|null,pages|null,
                toc_source:ol|paste|manual,chapters:ChapterInput[]}
EditionSummary = EditionDraft without chapters + {id,version,total}
Edition = EditionSummary + {chapters:Chapter[]}
Reader = {user_id,edition_id,done,total,percent|null}
Mine = Reader + {version,checked_chapter_ids:uuid[]}
Card = {id,title,author,cover:Cover|null,version,readers:Reader[]}
DeletedCard = Card + {deleted_at,deleted_by}
Book = Card + {description|null,ol_work_id|null,editions:EditionSummary[]}
Snapshot = {revision,books:Card[]}
Page<T> = {items:T[],next_cursor|null}
Hit = {provider:ol|google,provider_id,title,author|null,ol_work_id|null,
       isbn13|null,cover_ref|null,pages|null}
Prefill = Hit + {description|null,editions:EditionDraft[],warnings:string[]}
Candidate = {book:Card,editions:EditionSummary[]}
```

- Start tracking with `version: "0"`. Stale mutations return `409 stale_version` with fresh version.
- Pagination: `limit` 1–100 (default 40), cursor bound to query + space (`created_at,id` books; `deleted_at,id` trash; offset search). Search query 1–200 chars. Max 1,000 chapters per edition.
- Typed error envelope: `{ "error": { "code", "message", "request_id", "details" } }`. Standard codes: `400 malformed`, `401 unauthenticated`, `403 forbidden`, `404 unavailable|invite_unavailable`, `409 duplicate_book|possible_duplicate|identity_conflict|deleted_match|restore_conflict|confirmation_required|last_owner|stale_version`, `413 too_large`, `415 unsupported_media`, `422 invalid_input`, `429 rate_limited`, `502 provider_failure`, `503 temporarily_unavailable`, `500`.

### Polling & Contract Ownership
- `GET S/shelf` runs membership + revision inside a read-only `REPEATABLE READ` snapshot and computes a weak ETag over `(schema_version, space_id, subject, revision)`. Matching `If-None-Match` returns `304` with zero aggregate queries. Headers: `Cache-Control: private, no-cache`, `Vary: Authorization`.
- Frontend caches per `(subject, space)`, polls visible active space every ~15 s with jitter, refetches on focus/reconnect, cancels stale requests, backs off on errors, and immediately invalidates after mutations. Profile directory refreshes independently on focus for avatars. Local check writes serialize and reconcile optimistically against returned `Mine`.
- `docs/openapi.yaml` uses **OpenAPI 3.1.0**, domain tags, unique `operationId`s, global bearer JWT security (with `/api` overrides for auth proxy), closed writable schemas, typed `oneOf` errors, binary image bodies, ETag headers, materialized `Page<T>` schemas, and permission extensions. CI lints and verifies clean regeneration of the pinned TS client; feature workers treat `src/api/generated/` as read-only.

---

## 7. 3D Shelf & Provider/TOC Pipeline

### Provider Pipeline & 20-Book Experiment Takeaways
Live Phase 1 discovery probed 20 English books across 6 categories on Open Library (throttled ≤ 1.82 req/s) and Google Books (unauthenticated):
- **Open Library Search & Covers:** 20/20 search hits, 20/20 `cover_i`, 19/20 cover `HEAD 200` (1 retry; `archive.org` redirects take 2.4–4.2 s, 1 timeout at 26.6 s). Use `CoverID` (`b/id/{id}-L.jpg?default=false`) to avoid the 100 req/5 min ISBN cap.
- **Open Library Metadata & TOC:** 19/20 had `description` (15 `{type, value}` objects, 4 strings). **0/20 works** had `table_of_contents`. Only **1/20** default editions (`cover_edition_key`, absent on 3/20) had TOC (*Sapiens*); checking `cover_edition_key` ∪ `/editions.json?limit=20` yielded **7/20 (35%)** (0/7 fiction, 2/3 sci-fi, 2/4 non-fiction, 2/3 tech/CS, 1/3 bio). Prefer `number_of_pages_median` over single-edition `number_of_pages`.
- **Google Books:** **0/11 keyless requests succeeded** — HTTP `429 RESOURCE_EXHAUSTED` with `quota_limit_value: "0"`. Keyless fallback is dead; skip Google unless `GOOGLE_BOOKS_API_KEY` is configured. Google Volumes API has no structured TOC field.

**Pipeline rules:**
- Always send an identifying `User-Agent: Shelf/1.0 (<owner-contact>)` to Open Library.
- `provider_cache` keys: versioned provider + normalized path + sorted non-secret query + English locale. TTLs: search 6 h, details/TOC 7 d, misses (`404`) 1 h. Never cache `429`/outages as misses; serve bounded stale successes on transient errors with warnings.
- Coalesce in-flight requests per instance. Across instances, atomically reserve one OL slot in `provider_gate` by advancing `next_at` by `340 ms` from `greatest(clock_timestamp(), next_at)`; commit before sleeping/fetching; honor `Retry-After` globally.
- On work selection, inspect requested English/unspecified edition, then `cover_edition_key`, then up to 20 entries from `/works/{id}/editions.json?limit=20`. Deduplicate keys, use embedded TOCs (avoid 20 serial detail calls), offer neighboring editions as labeled choices, never transplant TOCs silently across ISBNs. Delay cover copy until selection.

### Deterministic Chapter Import & TOC Parser (Zero LLM Invention)
- Normalize CRLF/Unicode spaces, strip BOM/control chars, collapse inline whitespace, drop blank lines.
- Parse OL `table_of_contents` defensively (accept `string | TocItem` with optional `label`, `level`, `pagenum`, `title`, `type`). Preserve meaningful labels; use label alone if title is blank; drop empty/timestamp-only items; preserve source ordering. Group nested levels and preview top-level chapters first on long hierarchies (e.g. *Clean Code* 358 sub-entries) with a toggle for all subheadings.
- Pasted text parser: strip leading bullets, dot leaders/tabs + trailing Arabic/Roman page numbers, clear timestamp prefixes, and explicit page lines. Preserve chapter numbers, years, legitimate repeats, and plain trailing numbers. Golden cases: `"Chapter 2 … 17"` → `"Chapter 2"`, `"1984"` retained as ambiguous, `"00:10:24 Introduction"` → `"Introduction"`.
- Always show an editable preview with source count, exclusions, reorder, rename, and add. Flag ambiguous wraps, duplicates, and unusually long lists. Keep paste/manual entry visible from the start; empty chapter lists remain valid. Store plain text only and render escaped.

### React 19 CSR & 3D Shelf Architecture
- Stack: React 19, Vite, TypeScript, Tailwind v4, `motion/react`. Routes: login, join, spaces, shelf, add, book, trash, management (URL-addressable details + modal focus restoration).
- **3D Shelf (Sol-owned in `src/features/shelf/`):** `ResizeObserver` computes row capacity from container width and bounded spine widths from `pages`. Stable book IDs group into vertically scrolling rows with CSS `perspective`, `preserve-3d` front/spine/page planes, repeating paper-edge gradients, and shelf shadows. Animate `transform`/`opacity` on the selected book only. Mount expensive faces near viewport via `IntersectionObserver` (1-row overscan), reserve offscreen dimensions, lazy-decode covers, unmount distant textures, keep focus/selected rows mounted, avoid permanent `will-change`.
- Tap opens details; scroll gestures never trigger opens; hover runs only on fine pointers (`useHoverCapable()`). Each book shows compact avatar stack, per-reader progress rings, and overflow count. Accessible detail panel lists every tracking member, edition, checked count, and percentage; show personal checkboxes only when `T` permits.
- **Accessibility & Plain List Parity (Helium-owned list view):** Native buttons, visible focus, arrow nav, `Enter`/`Space`, `Escape`, dialog focus containment, accessible reorder controls, ≥44 px touch targets. `prefers-reduced-motion` disables rotations, springs, and audio. Persist plain semantic list preference (default when 3D unavailable), sharing identical data, dialogs, reader text, actions, and permissions. Validate 100+ books on mid-range phones and Safari with slow/broken images.

---

## 8. Target Repo Layout & Role Ownership

```text
/.gitignore  /.vercelignore  /.env.example  /README.md  /THIRD_PARTY_NOTICES.md
/vercel.json  /go.mod  /go.sum  /package.json  /package-lock.json
/vite.config.ts  /tsconfig.json  /index.html  /openapi.config.ts
/api/index.go
/internal/{app,auth,policy,db,httpx,spaces,invites,books,progress,providers,covers}/
/cmd/{migrate,maintenance,dev}/main.go
/db/migrations/0001_shelf.{up,down}.sql
/db/migrations/0002_cover_attempts.{up,down}.sql
/db/migrations/0003_reader_portfolio.{up,down}.sql
/db/migrations/0004_reading_page.{up,down}.sql
/db/migrations/0005_profile_identity.{up,down}.sql
/db/migrations/0006_indexes_and_handle_fix.{up,down}.sql
/docs/{PLAN.md,DECISIONS.md,openapi.yaml}
/src/main.tsx  /src/App.tsx  /src/styles.css
/src/api/{generated/,client.ts}
/src/{auth,router,queries}/
/src/ui/{controls,dialog,feedback}/
/src/features/{spaces,members,invites,search,bookForm,chapters,shelf,bookDetail,trash}/
/src/lib/{toc,audio,images}/
/tests/{contract,integration,e2e,fixtures}/
/.github/workflows/ci.yml
/dist/                                generated, ignored
/beui-bookshelf/                      untouched, ignored
/vanilla-javascript-and-css-library/  untouched, ignored
/3d-book-browsing/                    untouched, ignored
/3d-book-browsing v2/                 untouched, ignored
```

*(Note the space in `/3d-book-browsing v2/` — quote it in shell scripts and escape/anchor exact name in `.gitignore` and `.vercelignore`.)*

### Role Ownership Rules
| Role | Owns |
| --- | --- |
| **Senior (Sol)** | **3D scene (`src/features/shelf/` 3D book/shelf component & 100+ book lazy-loading performance)**, schema/migrations (`db/migrations/`), auth & Safari proxy, permissions/policy, duplicate matching, Go backend (`api/`, `internal/`, `cmd/`), OpenAPI (`docs/openapi.yaml`) + generated client, root build/deploy config, routing/queries, integration & contract tests, CI, hard bugs, integration wiring in `App.tsx`, and reviewing Junior code. |
| **Junior (Helium)** | Codebase inventory, docs research (`docs/PLAN.md`, `docs/DECISIONS.md`), scaffolding, plain CRUD & forms/screens (`spaces`, `members`, `invites`, `search`, `bookForm`, `chapters`, `bookDetail`, `trash`), **plain accessible list view**, `src/lib/{toc,audio,images}/`, attribution (`THIRD_PARTY_NOTICES.md`), component/unit tests, fixtures, e2e scenarios, and deployment chores. |

Only one writer per named subtree in any parallel wave. OpenAPI/contract changes go through Sol before client regeneration.

---

## 9. Execution Plan

### Phase 3 — Walking Skeleton (End-to-End 3D Book on Vercel Preview)
1. **Infra setup (Sol):** Create new Vercel Hobby project (`team_gpDv8cLtQ0Oppphx91PPwkcn`) with `dist/` + `go1.27.4` `api/index.go`. Configure `/api/*` → `/api/index.go` rewrite before asset/SPA fallback (verify no `/api/index` loop and JSON 404 for unknown API paths; Fluid Compute, separate preview/prod envs). Create new Neon Free project in `org-winter-sound-00354914` ("Ahmed"); test `0001_shelf.{up,down}.sql` on an isolated branch; configure pooled runtime + direct migration secrets; provision Better Auth (Google-only, password disabled) and exact trusted origins. Document local `vite` proxy + `go run ./cmd/dev` parity.
2. **Minimal contract freeze (Sol):** Freeze skeleton subset of `docs/openapi.yaml` and generate TS client.
3. **Parallel build:**
   - **Sol:** Google login proxy + EdDSA JWKS verification + profile sync; create/list space; create manual book with edition; shelf snapshot/ETag; track & check endpoints; **initial adapted 3D book/shelf view in `src/features/shelf/`** so the added book visibly renders **in 3D** on the deployed Vercel preview.
   - **Helium:** Sign-in presentation, space creation screen, **plain accessible shelf list view**, and two-chapter manual book form built from fixtures.
4. **Phase 3 Gate (deployed Vercel preview):** Verify on **real iPhone Safari** and desktop: sign-in → refresh → sign-out, owner creation, add manual book → **see the book in 3D** on the shelf (and in plain list view), persisted check after reload, `304` then changed `revision`, unauthorized rejection, no secrets in client bundle, plus one live Blob `PUT`/`DELETE` and one live Open Library request smoke test.

### Phase 4 — Parallel Waves
Each wave starts only after the prior integration gate passes.

| Wave | Sol (Senior) | Helium (Junior) | Integration Gate |
| --- | --- | --- | --- |
| **4A — Sharing** | Spaces, policy, invites, member concurrency, `owner_witness` invariant | `spaces`, `members`, `invites`, and `/join` UX | Two Google accounts, `last_owner` race, expired/revoked links, final-use race |
| **4B — Identity** | Books, editions, progress, trash, versioning, duplicate & soft-delete digests | `bookForm`, `chapters`, `lib/toc`, `bookDetail`, `trash` | Concurrent adds, confirmation retries, restore conflicts, switch editions, stable chapter reorder, cross-space isolation |
| **4C — Enrichment** | Providers, `provider_gate`/`provider_cache`, SSRF-safe covers, `cmd/maintenance` | `search`, `lib/images`, import preview, cover picker | Missing Google key, `429`, missing TOC, slow `archive.org` redirects, invalid upload, orphan cleanup |
| **4D — Rendering** | **Scale 3D shelf (`src/features/shelf/`)** for multi-row 100+ books, `IntersectionObserver` lazy textures, member progress rings/indicators & mobile tuning; batch queries, ETags, route integration | `lib/audio`, plain list parity, `THIRD_PARTY_NOTICES.md`, mobile/Safari QA fixtures | 100+ books on mid-range phone & Safari, two devices polling, focus refresh, revoked rights, keyboard & touch |

### Phase 5 — Release & AQE Plan

Astra Call #2 required account-bound refresh and retry, shared cover admission, and deploy-time verification of the managed OAuth verifier. It also called for durable cleanup, short invite-token retention, and creator-scoped revocation. The cover ledger in `0002_cover_attempts` passed up, down, and up on `preview-dev` with `0001_shelf` preserved. Findings #6 and #7 remain tracked as deferred HEAD contract parity and the production OAuth verification gate, respectively.
Follow the Agentic QE workflow (`fleet_init` before AQE MCP tools) and run real tests recording exact commands and outputs:
- **Sol:** Branch migration rehearsal, race & authorization suites, contract drift CI check, query plan inspection, Blob/Neon quota monitoring, secret review, and deployment rollback verification.
- **Helium:** Accessibility audit, reduced-motion checks, TOC parser golden fixtures, realistic mobile performance testing, and cross-browser e2e flow evidence.
- **Critical test matrix:** Every permission flag independently, stale grants, cross-space IDs, `last_owner` removal, ISBN-10/13 twins, simultaneous distinct confirmations, checked-chapter retirement, restore after identifier reuse, invite token leakage, and cover failure/SSRF paths.
- **Production gate:** Preview smoke tests green, owner production OAuth & Neon callback configured, recovery plan documented, backward-compatible migrations applied before traffic cutover, prior Vercel deployment kept available for instant rollback (never roll back schema over new user data).

---

## 10. Open Owner Questions
1. Which exact **production** and **stable preview** origins should be trusted, and who will configure the production Google OAuth client and `{NEON_AUTH_BASE_URL}/callback/google` redirect URI? (Supply secrets via deployment settings only.)
2. Which **contact email** should identify Shelf in the Open Library `User-Agent` header? (Google Books remains disabled until an API key is supplied.)
3. Confirm **public-by-URL** Vercel Blob storage is acceptable for uploaded book covers. If private images are required, decide before wiring Blob access (store access mode is immutable at creation).

---

## 11. Astra Call Ledger

| Call | Model & Effort | Scope | Status |
| --- | --- | --- | --- |
| Phase 0 Startup Check | `gpt-6.3-astra` (medium) | Preflight verification only | Completed |
| Planned Call #1 | `gpt-6.3-astra` (medium) | Phase 2 architecture, PostgreSQL data model, permissions, duplicate protocol, and task graph | Completed |
| Call #2 | `gpt-6.3-astra` | Security verdict for session binding, cover budgets and cleanup, and invites | Completed |
| Planned Call #3 | `gpt-6.3-astra` | Go/no-go review before production launch | Upcoming |
