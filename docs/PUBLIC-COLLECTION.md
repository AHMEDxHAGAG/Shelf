# The midnight shelf

Open [/classics.html](/classics.html) on the local Vite server. This is a standalone, read-only collection. Public access is limited to the static fixture. All database spaces remain private. The page has no script, API, member slots, session, arbitrary file URLs or user input. The content security policy blocks network connections from scripts. The edge can cache the page for an hour and serve stale copies while refreshing. No application rate limit or database migration is needed.

## Source review

Project Gutenberg lists the following editions as public domain in the United States. Each cover opens a short original introduction and links to the source-hosted full text. Check local rights before redistribution outside the US.

- [Alice’s Adventures in Wonderland](https://www.gutenberg.org/ebooks/11) by Lewis Carroll
- [Frankenstein](https://www.gutenberg.org/ebooks/84) by Mary Shelley
- [The Adventures of Sherlock Holmes](https://www.gutenberg.org/ebooks/1661) by Arthur Conan Doyle

Review any new title and its rights page before adding both links to the allowlist test. Never copy uploads, Drive IDs or member-authored metadata into this page.

## Before public launch

Run `node --test tests/classics.browser.mjs`. Check the canonical host and preview image in the HTML before a separately authorized deployment. Confirm the deployed page, links and social preview in a signed-out browser before announcing it. The local test does not publish books, provision a space or post to X.
