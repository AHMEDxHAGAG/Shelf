# Shelf — UI/UX Redesign Plan (Anti-Slop Overhaul)

> **Status: Implemented.** Historical design audit preserved below alongside the implemented reader portfolio, custom 96 KB DB-stored avatars (`0005_profile_identity`), and chapter page-bookmarking (`0004_reading_page`) features.
> All measurements and defects below are audited directly against fresh Chromium captures of the live production build (`index-BFf8CJTQ.js` / `index-C_e0qVLB.css`, deployed at `https://shelf-blush-tau.vercel.app`) across `1920×1080`, `1440×900`, and `390×844`.

---

## 1. Measured Audit of the Current Website

| Screen & Viewport | Content Width | Dead Horizontal Margin | Page Height (`scrollH`) | Inner Pane Scroll | Key Defect Observed |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **Shelf (`1920×1080`)** | `1152px` (`max-w-6xl`) | **384px/side (40% dead)** | `1,117px` (51 books = 3 rows) | — | Massive empty sides, stretched `1104px` search bar, unbounded vertical bays |
| **Shelf (`1440×900`)** | `1152px` (`max-w-6xl`) | **144px/side (20% dead)** | `1,117px` | — | Row 1 hover tooltip collides with search bar border; bottom bay cut off |
| **Book Detail (`1920×1080`)** | `1152px` (`max-w-6xl`) | **384px/side (40% dead)** | `1,185px` (+105px outer scroll) | **`6,024px` inside `962px`** | Double-scroll trap; **7 progress bars + 6 rings + 1 track = 14 progress widgets** |
| **Book Detail (`1440×900`)** | `1152px` (`max-w-6xl`) | **144px/side (20% dead)** | `1,005px` (+105px outer scroll) | **`6,024px` inside `782px`** | Double-scroll trap; only 1 cut-off chapter row visible above fold; always opens at Ch. 1 |
| **Mobile Shelf (`390×844`)** | `390px` | `0px` | `2,247px` (9 rows) | — | Endless vertical shelf stack (~2.7 screens for 51 books, ~7 screens for 130 books) |
| **Mobile Detail (`390×844`)** | **Overflows to `498px`** | Clipped off right edge | **`7,694px` (~9 screens)** | — | **Layout breakage**: `grid-cols-1` + `<select>` forces `498px` width; synopsis & controls clip |

---

## 2. Why the Current UI/UX Looks Like "AI Slop"

Shelf's core craft is genuinely distinctive — the warm archival paper palette (`#f7f5ee`), `Newsreader` editorial serif, dark forest ink (`#1f4734`), walnut 3D bookcase, uniform embossed cloth spines, and 3D cover-swing transition. It feels like "AI slop" because **generic SaaS dashboard chrome** was wrapped around that handcrafted core:

1. **40% Dead Horizontal Void (`max-w-6xl` Tunnel Vision)**
   - `SpaceSwitcher.tsx` (L127), `App.tsx` (L39), and `BookDetailDialog.tsx` (L832) hard-cap the entire app at `max-w-6xl` (`1152px`).
   - At `1920×1080`, `768px` sits empty on the sides while friend cards inside the cramped right box (`~710px`) truncate edition labels (`Penguin Classics Paper...`) and chapter titles (`Ch. 42 · Lady Russell's Quiet Counsel (Par...`).
2. **Endless Scrolling & Nested Double-Scroll Trap**
   - **Shelf**: Renders every shelf bay vertically without pagination or viewport budget (51 books = 3 desktop / 9 mobile rows; 150 books = 9 desktop / 25 mobile rows).
   - **Book Detail**: At `1440×900` and `1920×1080`, the outer document scrolls `105px` **while** the inner right card (`lg:max-h-[calc(100dvh-7.25rem)] lg:overflow-y-auto`) independently scrolls `6,024px`.
   - **Wrong Entry Anchor**: A 100-chapter book always opens at Chapter 1, forcing a reader on Chapter 38 to scroll past 37 crossed-out rows (and lose sight of Friends' Progress and the My Chapter dropdown).
   - **Mobile Detail**: Stacks everything into one `7,694px` (~9 screens) vertical tunnel.
3. **Everything in One Alignment (Stacked Full-Width SaaS Bands)**
   - **Shelf**: Stacks `Navbar` → `Hero Banner + KPI Counters` → `1104px Full-Width Search Bar` → `Bookcase` in four identical centered horizontal bands.
   - **Book Detail**: Inside the right card, `Reading Circle` → `6 Friend Cards` → `My Progress` → `My Chapter Box` → `100 Chapter Rows` are stacked top-to-bottom along one vertical axis.
4. **Card-in-Card-in-Card ("Box Soup")**
   - Five nested layers of rounded borders and shadows compete on Book Detail: canvas → `rounded-2xl` outer card → tinted Reading Circle panel → 6 `rounded-xl` friend cards → `rounded-full` chapter pills (plus `My Chapter` box, `Chapters` container, and 99 rounded `I'm here` pills).
5. **6× Redundant Progress Over-Signaling (14 Progress Visuals Simultaneously)**
   - Each reader is encoded five ways at once (track dot + circular SVG avatar ring + `done/total · %` + chapter pill + card progress bar), and yourself is duplicated again in `My Progress` (`37/100 (37%)` + full-width bar + `MY CHAPTER · Currently on:` + `<select>` + `You're here` pill).
6. **AI Boilerplate Copy, Micro-Noise & Layout Bugs**
   - Filler subtitle (`"Click any book on the shelf to inspect editions and track chapters together."`) wastes top-of-screen height.
   - Same edition name (`"Penguin Classics Paperback"`) repeats 6× across every friend card.
   - 99 dimmed `I'm here` pill buttons form a noisy stripe down the chapter list.
   - Row 1 hover tooltip collides with the search bar border (`Shelf3D.tsx`).
   - Programmatic `backButtonRef.current?.focus()` draws a stark focus ring on `← Back` on normal mouse clicks (`BookDetailDialog.tsx` L618).
   - **Mobile 498px overflow bug**: `BookDetailDialog.tsx` L894 uses `grid` (implicit `grid-cols-1` = `minmax(auto, 1fr)`) without `min-w-0` on grid children, letting native `<select>` options push the mobile layout to `498px` and clip text off the right edge.

---

## 3. Redesign Direction: Architectural Library & Editorial Reading Desk

Keep Shelf's physicality (warm paper, dark ink, `Newsreader` + `Plus Jakarta Sans`, walnut 3D bookcase, flying hardcover transition) and strip out the generic SaaS wrapper. Replace nested cards with **crisp 1px architectural hairline divisions directly on the paper canvas**, use the desktop width properly, and give every long collection an explicit stopping point.

### Anti-Slop Guardrails

| Dimension | Remove (Current Slop) | Replace With (Editorial Standard) |
| :--- | :--- | :--- |
| **Container Width** | `max-w-6xl` (`1152px`) everywhere | Fluid `max-w-[1760px]` with `px-5 sm:px-8 xl:px-12`; constrain prose/forms internally (`max-w-prose`) |
| **Surfaces & Borders** | 4–5 layers of nested `rounded-2xl` / `rounded-xl` cards & shadows | One warm paper surface (`#f7f5ee`), divided by `1px` hairlines (`border-line`); elevation reserved for 3D books, popovers, dialogs |
| **Alignment** | Stacked centered full-width bands | Separate spatial anchors: identity left, comparison center, actions & tabular numbers right |
| **Progress Signals** | Track + avatar rings + 7 bars + `%` + pills + duplicate "My Progress" | **One** shared chapter ruler + untruncated chapter title + relative delta (`+4 ahead`, `Same chapter`, `21 behind`) |
| **Long Lists** | Unpaginated shelf rows & 100 chapters from Ch. 1 | Viewport-fitted paginated bookcase; 20-chapter range tabs auto-opened to **your current chapter** |
| **Microcopy** | `"Click any book..."`, `"Currently on:"` above dropdown, 6× edition label | Zero filler text; show edition tag on a friend **only** when different from viewed edition; show `Set bookmark` only on hover/focus |

---

## 4. Screen-by-Screen Blueprint

### A. Global Top Navigation (`src/features/spaces/SpaceSwitcher.tsx`)
- Fluid container `max-w-[1760px] px-5 sm:px-8 xl:px-12`, slim `52px` (`min-h-13`) bar with `1px` bottom rule.
- Left: `Shelf` brand + subtle `/` + Space switcher dropdown.
- Right: Quiet `+ New space`, clean avatar/name (no pill border), and Sign out.

### B. Shelf View — Viewport-Fitted Library Wall (`src/App.tsx`, `src/features/shelf/Shelf3D.tsx`, `shelf3d.css`)

```text
+---------------------------------------------------------------------------------------------------+
| [Shelf]  /  December Readers v                                     + New space   (AR) Ada  Signout|
+---------------------------------------------------------------------------------------------------+
|  December Readers   51 books · 6 readers           [ Search shelf...         ] (Vol) Manage v [+Add] |
+---------------------------------------------------------------------------------------------------+
|  ==================================== WALNUT BOOKCASE CROWN ====================================  |
|  | [B01][B02][B03][B04] ... 22–28 tall spines spanning full fluid width ...       [B25][B26] |  |
|  |----------------------------------- SHELF 01 · 26 BOOKS -----------------------------------|  |
|  | [B27][B28][B29][B30] ... second full row fitting cleanly inside 100dvh ...     [B51]      |  |
|  |----------------------------------- SHELF 02 · 25 BOOKS -----------------------------------|  |
|  ================================================================================================  |
|  Books 1–52 of 137                                                   <- Prev   1  2  3   Next ->  |
+---------------------------------------------------------------------------------------------------+
```

1. **Single Asymmetric Toolbar (~64px tall)**:
   - Remove `READING SPACE` kicker, giant H1, filler subtitle, KPI counters, and the stretched `1104px` search bar.
   - Left: `Newsreader` space title (`clamp(1.65rem, 2.3vw, 2.25rem)`) + inline `51 books · 6 readers`.
   - Right: Scoped search input (`w-64 lg:w-80`), Sound toggle, **`Manage ▾` floating popover** (never pushes the bookcase down!), and `+ Add book`.
2. **Fluid Width & Viewport-Fitted Pagination**:
   - At `1920px` (`~1664px` usable), each walnut bay fits ~27–28 spines; at `1440px` (`~1344px`), ~22 spines.
   - Compute `rowsPerPage` from available viewport height (2 complete walnut rows on desktop = 44–56 books/page; 1 row on short viewports `< 760px`; 3 compact rows on mobile).
   - Footer index strip directly below the bottom plank (`Books 1–48 of 137` + `← Prev | 1 2 3 | Next →`; hidden when all books fit on 1 page).
   - Search filters across *all* pages; clearing search restores prior page & anchor book. On resize, retain the first visible book ID as anchor.
3. **Tooltip Clearance**:
   - Give Row 1 sufficient top clearance or flip top-row tooltips below the crown so they never collide with the search bar.
4. **Cover-Derived Book Spines (Tier 1 — In Scope; Zero Backend Changes)**:
   - **API Reality Check**: No public book API (Open Library, Google Books, Internet Archive, Goodreads, or Hardcover.app) serves isolated real book spine photos — only flat front covers. Custom photographed spine uploads (Tier 2) and retail scraping are **explicitly deferred out of scope for now**.
   - **Left-Edge Cover Palette Extraction (`src/features/shelf/bookColor.ts`)**:
     - For books with `book.cover.public_url` (CORS-enabled JPEG on Vercel Blob), sample the image onto a tiny offscreen `<canvas>` (`~24×36px`, cached in memory by `public_url`).
     - Derive `--shelf-cloth` from the **left 12% hinge strip** (weighted vertically to the middle 60% to avoid white jacket edges), compute a **WCAG AA (`>= 4.5:1`)** `--shelf-ink` foreground color (warm cream vs. deep ink), and derive a subtle `--shelf-foil` rule accent.
     - Fall back cleanly to the existing deterministic `bookAppearance(book.id)` archival cloth palette when a book has no cover or canvas sampling is unavailable.
   - **Framed Mini Cover Emblem (`src/features/shelf/Shelf3D.tsx`, `shelf3d.css`)**:
     - When a book's cover image loads, render a crisp recessed mini cover medallion (`~26×34px` desktop / `~22×28px` mobile, subtle `1px` foil frame) anchored cleanly near the foot of `.shelf3d-spine` with clear separation from the vertical title/author text and reader badges.

### C. Book Detail View — 3-Zone Editorial Reading Desk (`src/features/bookDetail/BookDetailDialog.tsx`, `SelectedBook.tsx`)

```text
+---------------------------------------------------------------------------------------------------------+
| [Shelf]  /  December Readers v                                             + New space  (AR) Ada Signout|
+---------------------------------------------------------------------------------------------------------+
| <- Shelf                                                                        100 chapters · 312 pages|
+-------------------------+---------------------------------------+---------------------------------------+
|                         |  READING CIRCLE            6 readers  |  YOUR BOOKMARK                        |
|     +-------------+     |  [DV]---[GH]-----[AR][ML]---[KJ]--[SP]|  Ch. 38 · A Sudden Fall...  37/100 ...|
|     |  3D Cover   |     |  Start                         Finish |  [ Jump to ch. or filter chapters... ]|
|     +-------------+     |---------------------------------------|---------------------------------------|
|                         |  Samir Patel                          |  1-20 | [21-40 *] | 41-60 | 61-80 |81+|
|  Persuasion             |  Finished                    Finished |---------------------------------------|
|  Jane Austen            |---------------------------------------|  [x] 35  An Unexpected Visitor        |
|                         |  Katherine Johnson                    |  [x] 36  Walks Along Winthrop         |
|  Penguin Classics       |  Ch. 68 · A Sudden Fall...  +30 ahead |  [x] 37  The Long Journey to Lyme     |
|  [Edition dropdown v]   |---------------------------------------|  =====================================|
|                         |  Maya Lin                             | | [ ] 38  A Sudden Fall...  [Current] |
|  Twenty-seven-year-old  |  Ch. 42 · Lady Russell's..   +4 ahead |  =====================================|
|  Anne Elliot is Austen's|---------------------------------------|  [ ] 39  Winter Evenings... (hover:Set|
|  most adult heroine...  |  Ada Reader (you)           * Current |  [ ] 40  The Reunion at Octagon Room  |
|  Read more v            |  Ch. 38 · A Sudden Fall...    37/100  |                                       |
|                         |---------------------------------------|     (Only these 20 rows scroll;       |
|  Manage book v          |  Grace Hopper                         |      Range tabs & Bookmark stay       |
|  (quiet popover)        |  Ch. 17 · The Long Journey  21 behind |      pinned at top!)                  |
+-------------------------+---------------------------------------+---------------------------------------+
   Zone 1: 280px fixed        Zone 2: minmax(340px, 1fr)             Zone 3: minmax(380px, 1.15fr)
```

1. **Zero Double-Scroll**:
   - Desktop (`>= 1024px`) locks the Reading Desk to `h-[calc(100dvh-3.5rem)] overflow-hidden`; **only Zone 3's chapter list scrolls**. Fall back to single document scroll on short screens (`< 680px` height) or `>= 175%` zoom.
2. **Zone 1 — Left Book Dossier (`270–300px` rail)**:
   - Borderless subtle tonal plinth behind the 3D cover; left-aligned serif title, author, edition selector (dropdown only when `> 1` edition), `line-clamp-4` synopsis, and quiet `Manage book ▾` popover.
   - Fix `← Back` focus ring so pointer clicks never show a focus outline.
3. **Zone 2 — Flat Reading Circle Ledger (`minmax(340px, 1fr)`)**:
   - Delete outer white card, 6 nested friend cards, 6 SVG avatar rings, and 6 mini progress bars.
   - Keep **1** interactive horizontal Chapter Ruler at top + flat hairline-separated Friend Ledger below.
   - Each row: avatar + name (plus edition badge **only** if different from viewed edition) | full untruncated `Ch. N · Title` | right-aligned relative delta (`+4 ahead`, `Same chapter`, `21 behind`, `Finished`, `Not started`).
   - Clicking a friend previews their chapter in Zone 3 (dashed highlight + `"Viewing Maya's chapter · Back to mine"`) without changing your saved bookmark.
   - Show first 6 readers + `"View all N"` searchable drawer for large circles; collapse Zone 2 cleanly for solo readers (0 friends) so Zone 3 widens.
4. **Zone 3 — Pinned Bookmark + 20-Chapter Range Windows (`minmax(380px, 1.15fr)`)**:
   - **Pinned Header**: `Your bookmark · Ch. 38 · Title` (`37/100`), secondary `•••` menu (`Mark finished`, `Reset progress`), and `Filter chapters or type #...` input. Delete duplicate `My Progress` block and native 100-item `<select>`.
   - **Chapter Range Tabs** (when `> 20` chapters): `1–20 | 21–40 | 41–60 | 61–80 | 81–100`, with dots marking your range and friends' ranges. **Auto-opens on your current chapter's range** (e.g., `21–40`). Filter searches all chapters across all ranges.
   - **Clean Chapter Rows**: Tabular number + checkbox + title + inline friend avatar pins. Reveal `Set bookmark` **only on hover or keyboard focus** (eliminating 99 dimmed pill buttons). Confirm or offer inline **Undo** when jumping backward unchecks completed chapters.

### D. Responsive & Mobile Breakpoints

- **`>= 1280px` (Desktop / Ultrawide)**: 3-Zone Reading Desk (`280px | 1fr | 1.15fr`), `max-w-[1760px]`, `100dvh` locked.
- **`1024px–1279px` (Laptop)**: Compact horizontal book strip at top + 2-column split below (`Reading Circle` | `Chapters`).
- **`< 1024px` / `390×844` (Mobile)**:
  - **Fix `498px` overflow bug**: `grid-cols-[minmax(0,1fr)]`, `min-w-0` on all grid/flex children, remove oversized native chapter `<select>`.
  - **Kill `7,694px` endless scroll**: Compact horizontal book header → Pinned `"My Bookmark"` strip → **`Reading Circle (6)` | `Chapters (38/100)` tabs** + 20-chapter range tabs (~`900–1,300px` height instead of `7,694px`).

---

## 5. Phased Implementation Roadmap (Zero API Changes Needed)

| Phase | Scope | Files |
| :--- | :--- | :--- |
| **Phase 1: Fluid Shell & Mobile Overflow Fix** | Fluid `max-w-[1760px]` container, slim navbar, fix mobile `498px` overflow, fix `← Back` focus ring. | `src/features/spaces/SpaceSwitcher.tsx`, `src/App.tsx`, `src/auth/AuthProvider.tsx`, `src/features/bookDetail/BookDetailDialog.tsx` |
| **Phase 2: Paginated Library Wall, Compact Toolbar & Cover-Derived Spines (Tier 1)** | 1-row asymmetric shelf toolbar, floating Manage popover, viewport-fitted `Shelf3D` pagination + cross-page search, Row 1 tooltip clearance, cover-edge `--shelf-cloth`/`--shelf-ink` palette extraction (`bookColor.ts` fallback) + framed mini cover emblem on covered spines. | `src/App.tsx`, `src/features/shelf/Shelf3D.tsx`, `src/features/shelf/bookColor.ts`, `src/features/shelf/shelf3d.css` |
| **Phase 3: 3-Zone Editorial Reading Desk & Chapter Ranges** | 3-zone hairline layout, flat Friend Ledger + chapter preview, pinned Bookmark header + 20-chapter range tabs auto-opened to user's chapter, hover/focus `Set bookmark` + Undo, mobile tabs. | `src/features/bookDetail/BookDetailDialog.tsx`, `src/features/bookDetail/SelectedBook.tsx`, `src/styles.css` |
| **Phase 4: Polish, Accessibility & Visual Sign-Off** | Keyboard nav, `prefers-reduced-motion`, 200% zoom, empty/solo/read-only states, Chromium verification across `1920×1080`, `1440×900`, `1366×768`, `390×844`. | Test suites + visual verification |

---

## 6. Acceptance Criteria

1. **Desktop Width**: At `1920×1080`, usable content spans `>= 1600px` (`<= 12%` dead margin vs. `40%` today); Shelf shows `>= 24` books/row.
2. **Shelf Pagination & Tier 1 Cover-Derived Spines**: 51–137 books fit cleanly in `100dvh` with visible pagination (`Books X–Y of Z`), cross-page search, and restored page/focus on Back. Covered books sample spine cloth colors from their actual cover hinge with `>= 4.5:1` contrast and show a framed mini cover emblem (falling back cleanly to archival cloth colors when coverless).
3. **Zero Double-Scroll**: At `1920×1080` and `1440×900`, `document.documentElement.scrollHeight === window.innerHeight`; only the chapter window scrolls.
4. **Instant Orientation**: Opening a 100-chapter book on Ch. 38 lands directly on `21–40` with Ch. 38 visible above the fold beside all 6 friends' untruncated chapter positions and relative deltas.
5. **Anti-Slop Visual Budget**: Max 1 shared reading ruler; 0 nested friend cards; 0 duplicate progress bars or avatar rings; `Set bookmark` only on hover/focus.
6. **Safe Interactions**: Clicking a friend previews their chapter without mutating saved state; backward bookmark jumps warn or offer Undo; API errors preserve prior state and offer Retry.
7. **Mobile Integrity**: At `390×844`, `scrollWidth === 390` everywhere (zero clipping) and Book Detail height stays `< 1,600px` (down from `7,694px`).
