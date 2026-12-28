# Contributing to Shelf

Start with a small change you can demonstrate in the library. Search existing issues first. For a new interaction, describe what the player is trying to do and where they get stuck. Use the [security policy](SECURITY.md) for private reports and follow the [code of conduct](CODE_OF_CONDUCT.md).

## First checkout

Fork Shelf, clone your fork and create a short-lived branch from `stage`.

```sh
git switch stage
git pull --ff-only
git switch -c fix/describe-the-change
npm ci
npm run typecheck
npm test
```

The frontend tests run without a real account. See [local setup](docs/SELF-HOSTING.md#local-setup) for the Go server, PostgreSQL migrations, Google sign-in and storage. Use disposable local databases and your own development credentials. Keep PDFs, invites, cookies and voice data out of fixtures and screenshots.

## Where to work

| Change | Start here |
| --- | --- |
| Movement, interaction prompts, voice and seating | `src/features/library/`, `internal/presence/` |
| Book details, reading and annotations | `src/features/bookDetail/`, `src/features/pdfs/`, `internal/pdfs/` |
| Space permissions and API | `internal/policy/`, `internal/app/`, `docs/openapi.yaml` |
| Database | Add a numbered up/down migration pair in `db/migrations/`. Rehearse on an isolated database. |
| Shared controls | `src/ui/`, `src/styles.css` |
| Room and avatar | `art/library/web/`, `art/reader/`, `public/library/` |

For API changes run `npm run gen:api` and commit the generated schema. To rebuild the room, run the following from the repository root with Blender installed.

```sh
blender --background --factory-startup --python-exit-code 1 --python art/library/web/export_web_library.py
```

Review the export report and test chair approaches, stairs, shelf markers and spawn positions after layout changes. Include the matching manifest with the model.

## Before opening a pull request

1. Add a regression test for a bug. Check keyboard and touch behavior, reduced motion, a narrow screen and the WebGL fallback for UI changes.
2. Run the checks relevant to your change. The [self-hosting guide](docs/SELF-HOSTING.md#5-run-tests--checks) lists the five database variables. Go integration suites skip without them. The browser checks use Chromium or `CHROME_BIN`.
3. Record any new code or assets in [the credits](THIRD_PARTY_NOTICES.md), including origin, author, terms and edits. For dependencies, run `go mod download` and `npm run notices` after installing the updated lockfile. Include the updated inventory.
4. Target **stage**. Link the issue, describe how to reproduce the result and list any checks you could not run. Maintainers squash changes into a [versioned production release](docs/RELEASING.md).

```sh
npm run check:api
npm run typecheck
npm test
npm run build
npm run test:reader-mobile
npm run test:reader-contrast
go vet ./...
go test -race -p 1 ./...
```

By submitting original work you agree to license it under [GPL-3.0-only](LICENSE). Submit only material you have permission to contribute and retain upstream notices.
