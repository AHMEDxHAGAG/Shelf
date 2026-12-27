# Shelf — Architecture Decision Records

> Companion to [PLAN.md](PLAN.md). Decisions reflect Phase 1 discovery evidence and Phase 2 Architecture Call #1 (`gpt-6.3-astra`, medium). Status `Accepted` indicates design approval prior to Phase 3 implementation.

---

## ADR-001: CSS 3D via Adapted MIT Codebases

- **Status:** Retained for the portfolio shelf. The live multiplayer room now uses Three.js and Blender assets.
- **Context:** Four CSS 3D / DOM bookshelf codebases exist locally at the project root: `/beui-bookshelf/`, `/vanilla-javascript-and-css-library/`, `/3d-book-browsing/`, and `/3d-book-browsing v2/`. No Three.js/WebGL reference exists, and the app must stay smooth with 100+ books on mid-range mobile phones and Safari.
- **Decision:** Build the 3D bookshelf with pure DOM + CSS `preserve-3d` transforms and `motion/react`, adapting reviewed parts of `/beui-bookshelf/` (MIT per docs frontmatter at `https://beui.dev/components/motion/bookshelf.md`) and `/vanilla-javascript-and-css-library/` (MIT, Shirin Manzari). Treat `/3d-book-browsing/` and `/3d-book-browsing v2/` as visual inspiration only. Keep all four directories untouched and root-anchored in `.gitignore` and `.vercelignore`. Sol owns `src/features/shelf/` (initial 3D book in Phase 3; 100+ book scaling in Wave 4D); Helium owns the plain semantic list view and `lib/audio`.
- **Alternatives Rejected:**
  - *Three.js / WebGL room:* Higher GPU/battery cost, WebGL context-loss risks on mobile Safari, harder text crispness and accessibility, and no reusable local reference.
  - *Copying `3d-book-browsing` / `3d-book-browsing v2` directly:* Hardcoded radio-button state machines, fixed pixel layouts, missing assets, known Safari bugs, poor keyboard/a11y support.
- **Consequences:** Crisp native text, strong screen-reader/keyboard support, zero WebGL overhead, and clean reduced-motion/list parity. Requires `ResizeObserver` multi-row layout and `IntersectionObserver` lazy cover mounting to avoid `beui-bookshelf`'s single-row shrink and eager `<img>` issues. `THIRD_PARTY_NOTICES.md` must retain MIT notices and verify `beui-bookshelf` local license details for `switch.tsx` and `lib/sounds/*`.

---

## ADR-002: Single Go Vercel Catch-All (`api/index.go`) + Vite CSR (`dist/`)

- **Status:** Accepted
- **Context:** Shelf runs on a single Vercel Hobby project (`team_gpDv8cLtQ0Oppphx91PPwkcn`, non-commercial, Fluid Compute 300 s max duration, 1 vCPU / 2 GB RAM, 4.5 MB body limit, 250 MB binary cap).
- **Decision:** Build the frontend as a Vite React 19 CSR SPA outputting to `dist/`, and serve all backend routes from a single catch-all Go handler (`api/index.go` exporting `Handler(w, r)`) using root `go.mod` (`go1.27.4`). Route `/api/*` → `/api/index.go` in `vercel.json` before static assets and SPA fallback (`/((?!api/).*)` → `/index.html`). Day-to-day local development uses `vite` (proxying `/api`) + `go run ./cmd/dev`.
- **Alternatives Rejected:**
  - *Multiple `api/*.go` functions:* Splits warm pools, increases cold starts, and complicates shared middleware and routing.
  - *Go Framework Preset (`main.go` server):* Optimized for Go-primary apps; mixing with Vite static asset serving adds friction compared to `api/index.go` + `outputDirectory: "dist"`.
  - *Next.js / SSR:* Unnecessary runtime split and framework overhead for a private authenticated app whose backend is Go.
- **Consequences:** One warm Go binary, simple `net/http` routing, low memory/size overhead, and clean parity between local dev and Vercel. First Phase 3 deploy must verify exact `r.URL.Path` preservation and prevent `/api/index` rewrite loops.

---

## ADR-003: Go Direct Vercel Blob `PUT` with Staged Cover Assets

- **Status:** Accepted
- **Context:** User-uploaded covers (browser-resized `<500 KB`) and provider-fetched covers (OL/Google) need durable storage within Vercel Blob Hobby limits (1 GB storage, 10k simple ops, 2k advanced ops, 10 GB transfer; hard cap). Vercel has no official Go SDK.
- **Decision:** Implement a small isolated `internal/covers` client performing direct HTTP `PUT` to `https://blob.vercel-storage.com/?pathname=<cover-key>` with `Authorization: Bearer <BLOB_READ_WRITE_TOKEN>`, `x-api-version: 13`, `x-content-type`, `x-add-random-suffix: 0`, and `x-vercel-blob-access: public`. Model covers as staged space-scoped rows in `shelf.covers` before attaching to a book; re-encode and validate all images in Go; enforce SSRF-safe pinned-IP downloads for provider covers; clean orphans (>24 h unattached, including trash check) via `cmd/maintenance`.
- **Alternatives Rejected:**
  - *JS `@vercel/blob/client` token exchange:* Requires a separate Node/TS serverless function duplicating Neon Auth JWT verification, async webhooks (needing ngrok locally), and a second upload codepath for provider covers.
  - *Storing images in Postgres:* Quickly exhausts Neon's 1 GB storage and 5 GB egress limits.
- **Consequences:** Single language, single unified upload/validation path, synchronous DB consistency, and zero extra functions. Because `x-api-version: 13` is Vercel's internal SDK protocol (not a public OpenAPI contract), isolate it behind `internal/covers` and smoke-test live `PUT`/`DELETE` in Phase 3. Store access mode (`public`) is immutable at creation; confirm with owner before provisioning.
- **Update (Migration `0005_profile_identity`):** Small user-uploaded profile avatars (capped at `<=384×384px`, `<=96 KB` re-encoded JPEG in `shelf.profiles.avatar_image`) are stored directly in PostgreSQL and served publicly at `GET /api/v1/avatars/{avatarId}` with `Cache-Control: public, max-age=3600` to avoid consuming Vercel Blob Hobby write operations. Book covers remain exclusively on Vercel Blob.

---

## ADR-004: Same-Origin `/api/auth/*` Go Reverse Proxy + EdDSA JWKS for Safari ITP

- **Status:** Accepted
- **Context:** Direct cross-origin browser calls from the app domain to `*.neonauth.*.aws.neon.tech` break under iPhone Safari ITP (third-party cookies stripped on cross-site `fetch()`). Neon Auth issues 15-minute EdDSA JWTs with `iss` and `aud` equal to origin only (`scheme://host`, no path) and omits `image`.
- **Decision:** Route `/api/auth/*` through a hardened `httputil.ReverseProxy` inside the Go entrypoint (`api/index.go`) reading `NEON_AUTH_BASE_URL` dynamically per environment. Allowlist paths/verbs, validate `Host`/`Origin`/`callbackURL`, strip upstream `Domain` from forwarded `Set-Cookie` headers so cookies become first-party host-only, and keep Better Auth CSRF/state/PKCE protections enabled. Verify bearer JWTs in Go using `golang-jwt/jwt/v5` + `MicahParks/keyfunc/v3` (`EdDSA` only, exact origin-only `iss` and `aud`, cached JWKS, rate-limited unknown-`kid` refresh, fail closed). Sync `display_name` and validated Google `avatar_url` via `POST /me/sync` using the proxied upstream session.
- **Alternatives Rejected:**
  - *Direct SPA calls to Neon Auth:* Breaks on iPhone Safari due to ITP blocking cross-site session cookies.
  - *Static `vercel.json` external rewrite:* Cannot switch `NEON_AUTH_BASE_URL` dynamically across preview/prod branches and cannot strip `Domain=` from `Set-Cookie`.
  - *Passing session JWT in redirect URL:* Leaks credentials into browser history, logs, and referrers.
- **Consequences:** First-party Safari-safe cookies and dynamic branch switching with one backend. Must pass a live **Phase 3 real iPhone Safari verification gate** (including Private Browsing). Never add `https://*.vercel.app` to Neon trusted domains.

---

## ADR-005: Deferred Composite Owner FK + Space-Level Serialization Lock

- **Status:** Accepted
- **Context:** Concurrent Vercel instances can race on membership changes, risking a space left with zero active owners or stale authorization reads during mutations.
- **Decision:** Enforce the at-least-one-active-owner invariant inside PostgreSQL via `spaces.owner_witness` + generated `witness_flag = true` with a `DEFERRABLE INITIALLY DEFERRED` composite foreign key to `members(space_id, user_id, is_owner)`, paired with a `CHECK` requiring owners to be active with all five flags true. Every space mutation begins by locking the `spaces` row `FOR UPDATE` under `READ COMMITTED`, rereads actor membership, locks targets, checks versions, and increments `spaces.revision` once per committed visible mutation. Transactions contain no network calls.
- **Alternatives Rejected:**
  - *Application-only owner count check:* Vulnerable to concurrent demotion/leave races under `READ COMMITTED`.
  - *`SERIALIZABLE` isolation globally:* Unnecessary retry complexity for small friend groups when row-level space locks already serialize writes deterministically.
- **Consequences:** Impossible to commit an ownerless space even under competing writes. Space-level serialization simplifies `spaces.revision` ETag semantics and concurrent invite/duplicate checks. Trade-off: writes within a single space serialize, which is negligible for friend-sized reading spaces provided transactions stay short and network-free.

---

## ADR-006: Partial Unique Indexes + `distinct_slot` + Cascading `book_active` Soft-Delete

- **Status:** Accepted
- **Context:** Books must prevent duplicate works (`ol_work_id`) and duplicate ISBNs (`isbn13`) among active rows, allow deliberate distinct copies with identical `(norm_title, norm_author)` after explicit user confirmation, and support soft-delete/restore without letting deleted rows block new active books or corrupting uniqueness on restore.
- **Decision:** Compute normalized title/author keys and canonical ISBN-13 exclusively in Go. Enforce uniqueness with partial indexes (`WHERE active` on `books`, `WHERE book_active` on `editions`). Use `distinct_slot` (zero UUID by default; `book.id` only when confirmed after a current title-only collision). Maintain `editions.book_active` via a composite FK referencing `books(space_id, id, active) ON UPDATE CASCADE`. Use digest-guarded `409` responses for `possible_duplicate`, `deleted_match`, `confirmation_required`, and `restore_conflict`. Soft-delete retains all descendants and blobs; no hard purge or auto-merge in v1.
- **Alternatives Rejected:**
  - *Database triggers for `book_active` sync:* Harder to reason about and test than native `ON UPDATE CASCADE` FK constraints.
  - *Hard delete or automatic merge:* Risk of irreversible loss of other members' reading history.
  - *Global unique index ignoring soft-delete:* Prevents re-adding a book after deleting it.
- **Consequences:** Database enforces race-free uniqueness across concurrent instances while cleanly supporting intentional distinct books and safe trash/restore. Requires explicit `23505` rollback/requery handling mapped to typed `409` DTOs.

---

## ADR-007: Edition-Scoped Chapter Progress + Stable Chapter UUIDs

- **Status:** Accepted
- **Context:** Different editions of the same work have different chapter structures (e.g., abridged, audiobook, translated, or revised editions). Editing a shared TOC must never silently shift or corrupt another member's checked chapters.
- **Decision:** Store chapters per edition with stable random UUIDs (`chapters.id`). A member has at most one `tracking` row per `(space_id, user_id, book_id)` pointing to their selected `edition_id`; `chapter_checks` keys on `(space_id, user_id, book_id, edition_id, chapter_id)`. Replacing a chapter list validates IDs, retires omitted chapters (`retired_at`) instead of deleting them, shifts surviving positions before assigning dense 0-based order, and assigns new UUIDs only to additions. Progress aggregates active chapters on the member's selected edition only (`done`, `total`, `floor(100 * done / total)` or `null`).
- **Alternatives Rejected:**
  - *Work-level shared chapter list:* Breaks whenever friends read different editions.
  - *Matching chapters by title or array index:* Silently corrupts checks on renames, insertions, or reorders.
  - *Deleting checks when switching editions or editing TOCs:* Destructive; loses user history on edition switches.
- **Consequences:** Switching editions away and back preserves checks seamlessly; editing a TOC never writes anyone's `chapter_checks` while keeping totals accurate (requiring confirmation with affected count/digest before retiring checked chapters).

---

## ADR-008: Open Library Primary + Optional Keyed Google Books + Postgres Cache & `provider_gate`

- **Status:** Accepted
- **Context:** Phase 1 testing verified Open Library works without keys (20/20 search, 19/20 covers) when identified with a contact `User-Agent`, whereas anonymous Google Books requests are hard-blocked with HTTP `429` (`quota_limit_value: "0"`). Serverless Vercel instances share no reliable in-memory rate-limit state.
- **Decision:** Use Open Library as the primary provider with an identifying `User-Agent`. Skip Google Books completely unless `GOOGLE_BOOKS_API_KEY` is configured (use keyed Google only for missing title/cover or absent OL hits). Store cached results in Postgres `shelf.provider_cache` (search 6 h, details/TOC 7 d, `404` misses 1 h; never cache `429`/outages). Coordinate global OL pacing across instances via `shelf.provider_gate` (`340 ms` spacing from `greatest(clock_timestamp(), next_at)`, commit before sleeping/fetching), plus per-instance in-flight coalescing.
- **Alternatives Rejected:**
  - *Keyless Google Books fallback:* Confirmed non-functional (`429`, zero quota).
  - *External Redis for rate limiting:* Adds another service/credential beyond the minimal Neon + Vercel stack.
  - *Direct browser-to-provider fetches:* Cannot coordinate global rate limits, exposes Google keys, and hits `archive.org` timeouts without caching.
- **Consequences:** Zero extra infrastructure, respects Open Library's ~3 req/s identified etiquette across all instances, and handles transient outages via bounded stale cache entries. Trade-off: slight Postgres write per uncached OL lookup and ~340 ms serialized spacing under burst searches.

---

## ADR-009: Deterministic TOC Parser with Zero LLM Invention

- **Status:** Accepted
- **Context:** In the 20-book Open Library experiment, 0/20 works had TOCs and only 7/20 (35%) had TOCs across `cover_edition_key` ∪ first 20 editions (0/7 fiction), with noisy shapes (missing `title`/`label`/`pagenum`, audiobook timestamps, 358-entry sub-hierarchies). Google Books exposes no structured TOC field.
- **Decision:** Treat Open Library TOCs as best-effort prefill only. Implement a deterministic, tested TOC parser in `src/lib/toc` (handling OL `string | TocItem` objects and pasted plain text with dot leaders, trailing page numbers, bullets, timestamps, and level grouping) that always requires an editable preview before save. Keep paste and manual entry visible from the start; allow empty chapter lists. Never call an LLM to synthesize or guess chapter titles.
- **Alternatives Rejected:**
  - *LLM-generated chapter lists:* Hallucinates inaccurate/edition-wrong chapters, adds cost/latency/keys, and breaks user trust in reading progress.
  - *Auto-saving parsed TOCs without preview:* Risk of silently importing 358 sub-entries, audiobook timestamps, or wrong-language editions.
- **Consequences:** Predictable, fast, zero-cost, and verifiable via golden unit fixtures (e.g. `"Chapter 2 … 17"` → `"Chapter 2"`, `"1984"` retained as ambiguous, `"00:10:24 Introduction"` → `"Introduction"`). Users always remain in control of their chapter list.

---

## ADR-010: 15-Second Jittered Weak-ETag Polling vs WebSockets

- **Status:** Accepted
- **Context:** Vercel Hobby serverless functions do not support persistent WebSockets or durable in-process background jobs, and friend reading spaces have low write frequency.
- **Decision:** Expose a compact `GET /spaces/{spaceId}/shelf` snapshot (no descriptions, chapter arrays, or image bytes) guarded by a weak ETag computed from `(schema_version, space_id, subject, spaces.revision)` inside a read-only `REPEATABLE READ` transaction. Return `304 Not Modified` with zero aggregate queries when unchanged. Poll the visible active space every ~15 s with jitter, refetch on focus/reconnect, cancel stale requests, back off on errors, and invalidate immediately after local writes.
- **Alternatives Rejected:**
  - *WebSockets / SSE:* Incompatible with Vercel Hobby serverless constraints; requires a separate realtime broker or external service.
  - *Delta event log / sync engine:* Premature complexity before measuring compact full-snapshot payload/latency at 100+ books.
- **Consequences:** Stateless, trivial caching, zero extra infrastructure, minimal Postgres wake/egress load on `304` hits. Trade-off: up to ~15 s lag for remote peer updates when idle. Note Neon Free auto-suspends after 5 min of inactivity; polling stops when tab is hidden.

---

## ADR-011: Reader-on-Join Invite Security

- **Status:** Accepted
- **Context:** Shareable invite links can leak via browser history, `Referer` headers, analytics, or chat previews, and allowing arbitrary role grants on invite links enables delegated privilege escalation.
- **Decision:** Generate 32-byte `crypto/rand` tokens (base64url encoded), persist only their SHA-256 `token_hash`, and reveal the link once as `/join#token=...` with referrers/analytics suppressed. Strip the URL fragment immediately with `replaceState`, hold it in memory until sign-in begins and use tab `sessionStorage` during the OAuth redirect, and send it in the JSON body of `POST /invites/accept`. Default to 1 use / 72 h (max 100 uses / 720 h). Always join as **Reader** (`T` only); owners promote afterwards. Return uniform `404 invite_unavailable` for invalid, expired, exhausted, and revoked tokens. Revoke invites if the creator loses `I` or leaves.
- **Alternatives Rejected:**
  - *Query-string tokens (`?token=...`):* Sent to servers, logged in HTTP access logs, and leaked in `Referer` headers.
  - *Storing plaintext tokens:* Database leak exposes all active invite links.
  - *Granting Editor/Admin on invite creation:* Enables non-owner inviters to escalate peers or accidentally mint overly powerful reusable links.
- **Consequences:** Strong resistance to token leakage, enumeration, and privilege escalation. Link creators see the join URL only once at creation time; lost links are revoked and regenerated.

---

## ADR-012: OpenAPI 3.1.0-First Generated TypeScript Client

- **Status:** Accepted
- **Context:** Senior (Sol) owns the Go API and Junior (Helium) builds frontend screens in parallel waves against frozen contracts. Manual DTO duplication drifts quickly across parallel work.
- **Decision:** Maintain `docs/openapi.yaml` (OpenAPI 3.1.0) as the single contract source of truth (global bearer JWT security, `/api` override for auth proxy routes, closed writable schemas, typed `oneOf` errors, binary image bodies, ETag headers, materialized `Page<T>` schemas, permission extensions). Lint and generate a pinned TypeScript client into `src/api/generated/` verified for clean regeneration in CI. Wrap it once in `src/api/client.ts` for token refresh, `304` handling, and request cancellation. Feature workers treat generated files as read-only; contract changes go through Sol before regeneration.
- **Alternatives Rejected:**
  - *Hand-maintained TS interfaces:* High drift risk during parallel Waves 4A–4D.
  - *Go-struct codegen only:* Couples internal DB/domain structs to wire DTOs and loses OpenAPI security/header/error precision.
- **Consequences:** Enables safe parallel waves between Sol and Helium from frozen DTOs, catches contract drift automatically in CI, and documents auth/error/ETag behavior explicitly. Small upfront discipline cost to update YAML and regenerate before UI changes.


---

## ADR-013: Phase 5 Session Binding, Cover Admission, and Invite Lifecycle

- **Status:** Accepted in Astra Call #2.
- **Session binding:** The client compares each refreshed JWT subject to the synchronized profile and invalidates the current generation on a subject mismatch. Pending requests abort and late results are discarded. The new account must complete `POST /me/sync` before its shelf loads. Existing requests cannot transfer to the new account.
- **Cover admission:** `0002_cover_attempts` serializes admission with a Postgres transaction advisory lock. Each subject gets ten attempts per rolling minute, two concurrent leases, and five unattached or pending covers across all spaces. The project reserves bytes against an 800 MB ceiling and writes against 1,500 operations per rolling 30 days. The attempt records its exact Blob key before upload. Finalization inserts the cover and commits the intent together inside the lease.
- **Cover cleanup:** Maintenance claims expired intents, checks for committed cover and book references including trash, and retries deletion by exact key. Ambiguous uploads get the remaining lease as a grace period before deletion. Failed deletions keep their reservation. Settled attempts expire from accounting after 30 days.
- **Invites:** The client consumes the tab-stored token on OAuth return and clears it on cancellation, terminal errors, and invite settlement. Revocation uses the same creator visibility rule as invite listing for members with invite permission. Owners retain space-wide invite access.
- **Release gate:** The version-scoped Preview rehearsal preserved `0001_shelf`. Production still requires deployment evidence for the managed OAuth challenge, one-time verifier redemption, Safari support, and credential redaction in application and platform logs. HEAD routing parity is deferred.

---

## ADR-014: Private PDF Reader Foundation

- **Status:** Accepted for the initial implementation of issue #54; delivery remains pending.
- **Decision:** The original plan for a standalone reader was superseded by the [GPLv3 Folio integration](../THIRD_PARTY_NOTICES.md). The reader also uses Three.js, PDF.js and pdf-lib. Store PDFs in dedicated private object storage using the AWS SDK for signing. Bind uploads to a size and SHA-256, prohibit overwrites, and pin reads to the verified object ETag. Retain a durable cleanup ledger beyond attachment deletion.
- **Consequences:** The first slice supplies validation, storage operations and migration `0007_edition_pdfs` without exposing any HTTP routes. Bucket setup, policy/quota enforcement, cleanup execution and reader UI follow as described in [the implementation tracker](./PDF-READER.md). Immediate revocation requires a delivery design beyond issuing signed URLs alone.
