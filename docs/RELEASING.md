# Releasing Shelf

Developers branch from **stage**, the default branch. **Production** receives one squash commit per version. GitHub Actions tests both branches. Automatic Vercel deployments are disabled. Promotion and deployment are separate operations.

## Promote a tested version

1. Update the version on stage with `npm version X.Y.Z --no-git-tag-version`. Update [the changelog](../CHANGELOG.md), migration notes and credits. Merge the pull request into stage.
2. Confirm the latest stage CI passed, review the diff against production and check the manual flows in [CONTRIBUTING.md](../CONTRIBUTING.md). Apply any required database migrations with a tested rollback plan.
3. From a maintainer checkout with Git, Node and authenticated GitHub CLI access, run `scripts/promote.sh vX.Y.Z`. It checks the version, CI conclusion and branch ancestry. It copies the tested tree to a single new production commit and records a merge back to stage. A concurrent push aborts the atomic update. Local worktrees stay unchanged.
4. Fetch and fast-forward your checkout. Verify the two branch trees and the new CI runs. The sync merge keeps the next release diff limited to new work.

```sh
git pull --ff-only
git diff --exit-code origin/production origin/stage
gh run list --branch production --limit 3
```

## Deploy only when ready

Set the Vercel project variables and token described in [AGENTS.md](../AGENTS.md). After production CI passes, tag the reviewed production commit with the version in its package.json. Replace the example with the approved version.

```sh
git fetch origin production
git tag -a v0.2.0 origin/production -m 'Shelf v0.2.0'
git push origin refs/tags/v0.2.0
```

The tag starts **Deploy Production (manual / tag)**. Check its summary, the live `/api/v1/health` endpoint and the deployed `/licenses.txt` version. Smoke-test sign-in, book pickup, sitting, reading, voice, and returning to the shelf. Publish release notes and supply the corresponding source with distributed builds. For rollback, select a previously verified version tag in the manual workflow after confirming database compatibility. Keep existing tags immutable.

## Source distribution

Use `git archive --format=tar.gz --prefix=shelf-0.2.0/ -o shelf-0.2.0.tar.gz origin/production` for a source snapshot. Verify that the version matches the build and the license and notices are present. Historical commits include third-party reference images. Before making existing history public, review permissions and sensitive data or publish from a clean snapshot. Confirm private security reporting is enabled for the public repository.

## Scheduled cleanup

The scheduled workflow runs the production code. Set Actions secrets separately from Vercel. It needs `DATABASE_URL_DIRECT`, `BLOB_READ_WRITE_TOKEN`, and the storage credentials in [the PDF guide](PDF-READER.md) when PDF storage is used. Set `BLOB_PUBLIC_HOST` when configured. Use the manual dry run to inspect counts before live cleanup. Missing database or live Blob configuration skips the run with a warning. Pending private PDF work with no storage configuration fails a live run.
