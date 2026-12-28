# Shelf — Minimal Brand Kit

**What it is:** A quiet 3D library you walk into with friends—pull a book or PDF off the shelf, grab a chair, turn on the radio, and study together.

---

## Logo System

The **Shelf** emblem locks two open-book silhouettes in rotational symmetry to form a single sculpted **S**. Keep the logo strictly monochrome (`#F1ECE2` on dark espresso, `#171512` on light paper) so sage and terracotta stay reserved for live UI states inside the 3D room.

## Color Palette

| Token | Hex | Role |
| :--- | :--- | :--- |
| Espresso | `#171512` | Primary dark room backdrop (never pure `#000000`) |
| Surface | `#211E1A` | Floating HUD cards, modals, buttons |
| Paper | `#F1ECE2` | Primary text, logo mark, open book pages |
| Banker's Sage | `#82C4A0` | Active buttons (`Sit`, `Continue reading`), online dot, italic accent |
| Terracotta | `#C86D4B` | Physical bookmark ribbon & subtle warm highlights |

## Typography

- **Editorial Serif:** `Newsreader` (fallback: `Charter, Georgia, serif`) — headlines, book titles, wordmark.
- **UI Sans:** `Plus Jakarta Sans` (fallback: `Inter, sans-serif`) — HUD controls, page numbers, buttons, eyebrow labels.

## Landing Page Copy

- **Eyebrow:** `A 3D LIBRARY FOR STUDYING TOGETHER`
- **Headline:** `Pull a book. *Grab a chair.*`
- **Subheadline:** `Upload your PDFs and books to a shared 3D shelf, sit down in the room, and mark up pages while your friends read alongside you.`
- **Primary Button:** `Enter with Google`
- **Helper Text:** `Free to join. No setup.`
- **Footer Tagline:** `Save a seat.`

## Shipped assets

Use [the paper mark](../public/shelf-mark.svg) on dark surfaces and [the espresso mark](../public/shelf-mark-dark.svg) on light surfaces. The shared ShelfBrand link keeps its accessible name when the wordmark is hidden. Keep the mark square.

The [manifest](../public/manifest.webmanifest) lists the install icons. The [social card](../public/og-image-1200x630.png) is referenced by an absolute URL in index.html.
