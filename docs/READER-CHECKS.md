# Reader checks for 0.12.0

## Switching books while seated

The desk picker passes the chosen book ID through the reader’s close handler. This lets pending reading progress and ink save before the room receives the switch. The room keeps the current seat. A blocked save must leave the reader available for retry.

- The seat regression in `tests/library-interaction.test.ts` starts seated, navigates shelf rows and opens a book without changing the seat.
- The reader fixture in `tests/fixtures/mobile-reader.tsx` opens the audio mixer, shelf search, study controls and private notes. It then picks a second title and checks the destination ID at widths of 320, 360, 390 and 480 CSS pixels.
- The catalog and picker fixture uses 320×780, 360×800, 390×844, 844×390, 768×1024, 1024×768 and 1280×780. It checks focus, long titles, current-book protection, selection and overflow. It runs axe against the catalog and open picker.

## Study and notes

The study controls expose the timer and goals from the room and reader. Use the leaderboard sharing switch to control inclusion. Timer ticks have live announcements disabled. Reaching a target has a separate status message.

The notebook regression in `src/features/notes/boardSync.test.ts` saves and reloads 12,000 elements against a simulated paginated API, then checks that one edit sends only the changed element. The Chromium whiteboard test exercises pen input and saving. The sync test does not measure frame rate while drawing a 12,000-element scene.

Run `npm test` and `node --test --test-concurrency=1 tests/reader-mobile.browser.mjs tests/private-notes.browser.mjs` with Chromium available. Device emulation and automated checks cannot establish screen reader compatibility or real stylus latency. For device testing, use a physical keyboard, VoiceOver or TalkBack, and a stylus. Repeat the book switch with unsaved ink and check that the previous book retains the mark.
