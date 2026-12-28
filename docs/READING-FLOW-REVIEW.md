# Reading flow review

[Open the editable design board](reading-flow.svg). The SVG groups the catalog, desk picker, split reader, phone controls and color swatches for import into Figma. It uses fictional progress and space data. This is a review draft. Design approval and a live Figma file are outstanding.

## Priority and evidence

| Priority | Reader obstacle | Change and verification |
| --- | --- | --- |
| P0 | A scan without useful metadata could land on the first edition. | [Batch review](https://github.com/AHMEDxHAGAG/Shelf/pull/235) requires an explicit existing edition. Check the final label, rights confirmation, failed-file retry and preservation of existing PDFs. |
| P0 | On a phone the whiteboard covers the reader, but Tab could leave the visible sheet. Drawing tools measured 24 × 44 CSS pixels at 360 px. | Keep Tab inside the phone sheet. Leave the adjacent page reachable on tablets. Wrap tools at narrow pane widths. The Chromium notes fixture checks focus, bounds, target size and saving an actual pen stroke. |
| P1 | A reader returning home could lose sight of the timer or follow a nested book URL to an unknown route. | [Catalog study controls](https://github.com/AHMEDxHAGAG/Shelf/pull/237) put the timer and private streak next to the space choice. The selected space sets the leaderboard destination. Reopen a linked book without starting another session. |
| P1 | A late return from book detail could ask the room to restore shelf focus while seated. | Consume the return once without changing a seated camera. Keep normal focus restoration for readers in the aisle. |
| P2 | A guest needs a clear boundary between sample books and members’ libraries. | [Public collection](https://github.com/AHMEDxHAGAG/Shelf/pull/236) labels source and US copyright status, opens a publisher-hosted text and uses no member data. |

## Seated reading findings for #217

Reviewed stage commit `28e7086` locally. The normal seated action already opens a picker. Find and Next bay already avoid moving the camera while seated. The remaining defensive change covers a return from the fallback detail flow. The workspace normally supplies a closed-book ID only when the room is unavailable. The regression injects a late event into a seated workspace. It does not establish that the live site teleported a reader.

In `tests/live-library.test.tsx`, sit at seat zero, try Find and Next bay, dismiss the picker with Escape, then select a book with Enter. Check that the canvas stays mounted, the chair remains occupied and no call requests a shelf camera. Check the same canvas after switching an open book. Keep the existing first-click browse and second-click pickup behavior for a visible spine. See [reader checks](READER-CHECKS.md) for the pending-ink scenario. An authenticated live run and posting results on the issue require separate authorization.

## Interaction references from X

| Reference | Design decision |
| --- | --- |
| [Bookmarks](https://blog.x.com/en/product/bookmarks) | Keep personal saving separate from sharing. Leave the lock and the word “Private” visible while editing. |
| [Reader mode](https://blog.x.com/en_us/topics/product/2021/twitter-smarter--twitter-harder-with-twitter-blue) | Reduce navigation around sustained reading. Put secondary controls under More on narrow screens and keep switching books within reach. |
| [Making Spaces accessible](https://blog.x.com/en_us/topics/company/2021/making-spaces-accessible) | Pair live room activity with a readable status. Announce session transitions and silence individual clock ticks. |
| [Mission control](https://blog.x.com/en/company/au-introducing-fabric-mission-control) | Keep frequently checked progress near the choice of workspace. Show the last visit without entering that space automatically. |

These are public product references. A curated board of individual designer posts on X remains open.

## Tokens and release checks

Use Newsreader for titles and Plus Jakarta Sans for controls. Use 8 px between related actions, 16 px within panels and 24 px between tasks. Preserve a 44 × 44 CSS pixel touch area. Use opaque surfaces behind essential labels when the room lighting varies. The measured sRGB contrast ratios below apply to solid colors.

| Pair | Ratio |
| --- | --- |
| Ink #f1ece2 on surface #211e1a | 14.10 to 1 |
| Muted #b5ae9f on surface #211e1a | 7.52 to 1 |
| Accent #82c4a0 on surface #211e1a | 8.18 to 1 |
| Notes #352f28 on paper #faf8f4 | 12.46 to 1 |
| Desk caption #c9bda9 on panel #241f17 | 8.83 to 1 |

1. Check signed-out entry, an empty account, valid and invalid invites and the return to All spaces. Keep WebGL unloaded until a space is opened.
2. Check the catalog and desk picker with axe at phone, landscape phone, both tablet orientations and desktop widths. Verify the session, goal and leaderboard controls with keyboard navigation.
3. Open a book, write, reload and switch accounts. Check the shared room board and the public portfolio for unintended exposure. Verify subscription to the leaderboard remains opt-in.
4. Test the live room, sign-in, settings and public portfolio with assistive technology on real devices before claiming WCAG conformance. A browser fixture cannot assess the entire journey or physical stylus latency.

The reader and catalog changes reuse existing storage. Migration `0033_private_boards` already separates boards by user and book. Keep the subsequent `0034_single_owner` migration in place. No schema change or version bump accompanies this review.
