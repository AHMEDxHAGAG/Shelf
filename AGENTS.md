# Shelf — Agent Notes

## Deployment (read this first)

**Automatic Vercel deployments are OFF. Merging or pushing code does
NOT deploy anything.** This is deliberate: merge freely from GitHub,
and ship to production only when you explicitly release.

How it is wired:

- `vercel.json` contains `"git": { "deploymentEnabled": false }`.
  This turns off Vercel's GitHub integration auto-deploys (production
  and preview) for every branch and PR. Pushing, merging a PR, or
  opening a PR creates **no** Vercel deployment and no Vercel check.
- GitHub Actions CI (`.github/workflows/ci.yml`) still runs on PRs and
  pushes to `stage` and `production` — it only tests/lints, it never deploys.
- Production deploys happen **only** through
  `.github/workflows/deploy-production.yml`, triggered by:
  1. pushing a version tag matching `v*`, or
  2. manually running the workflow from the repo's **Actions** tab
     ("Deploy Production (manual / tag)" → Run workflow).

### Git workflow for every task

1. Run `git status -sb` and `git fetch --prune origin --tags`. Preserve local
   work. Start features from the latest `stage` and target PRs there.
2. Before merging a contributor branch, check its latest remote tip and
   PR history. A squash can leave commits outside the ancestry even when
   their changes shipped. Compare the feature tip with its original squash
   commit and review subsequent fixes. Resolve conflicts individually.
3. Review the diff, run the relevant tests and check CI for the exact
   pushed commit. During development, production falling behind is expected.
   Never advance production just to clear GitHub's comparison badge.
4. When asked to promote, use the release process below. Avoid manual
   stage-to-production PRs and duplicate squash merges. If the files already
   match, check whether only the history needs synchronization.

### Ship a release

Target `stage` for development. Follow [the release guide](docs/RELEASING.md) to promote a green commit with `scripts/promote.sh vX.Y.Z`. This creates one versioned production commit and syncs it into stage. A promotion leaves the running site unchanged.

Fetch both branches after promotion. Record the production release SHA,
verify both trees match and wait for CI on both tips. Only when asked to
deploy, push the matching annotated version tag on that release SHA.
Never move an existing tag. For manual deploys select `production` or its
release tag. Verify the workflow summary, live health and version in
`/licenses.txt`. Smoke-test the affected flows.

```bash
curl -fsS https://shelf-blush-tau.vercel.app/api/v1/health
```

### Finish a promotion or reconcile a squash

After the requested release steps, synchronize the histories so both
branches point to one commit. For a standalone history sync, first confirm
the user requested it. GitHub counts commits even when files match.

Run the following in Bash after confirming CI passed on both reviewed
tips. If the trees differ or production is not an ancestor of stage,
stop the sync and inspect the differences. Never discard changes, reset
a shared branch or force-push to clear the count.

```bash
(
  set -euo pipefail
  git fetch origin stage production
  prod=$(git rev-parse origin/production)
  stage=$(git rev-parse origin/stage)
  if [[ "$prod" != "$stage" ]]; then
    git merge-base --is-ancestor "$prod" "$stage"
    tree=$(git rev-parse "$prod^{tree}")
    test "$tree" = "$(git rev-parse "$stage^{tree}")"
    # Keep production as first parent and preserve the release tag.
    sync=$(git commit-tree "$tree" -p "$prod" -p "$stage" \
      -m "Synchronize stage and production histories after squash")
    git push --atomic origin "$sync:refs/heads/production" "$sync:refs/heads/stage"
  fi
  git fetch origin stage production
  git rev-list --left-right --count origin/production...origin/stage
  test "$(git rev-parse origin/production)" = "$(git rev-parse origin/stage)"
)
```

Expect `0 0`. If the push is rejected, fetch and review the new tips
before retrying. Fast-forward clean local checkouts and check both CI
runs. A history-only merge needs no new version, tag or deployment.

### Required GitHub settings (one-time)

Under **Settings → Secrets and variables → Actions**:

| Name | Kind | Value |
| --- | --- | --- |
| `VERCEL_TOKEN` | Secret | A Vercel access token for the team that owns the `shelf` project (create at vercel.com → Settings → Tokens). **Never commit this.** |
| `VERCEL_ORG_ID` | Variable | Vercel team/org id (`team_...`) that owns the project |
| `VERCEL_PROJECT_ID` | Variable | Vercel project id (`prj_...`) of the `shelf` project |

If any of these is missing the workflow fails fast with a clear
`::error::` naming what to set — it never silently deploys.

### Re-enabling automatic deployments (undo)

1. Remove the `"git": { "deploymentEnabled": false }` block from
   `vercel.json` (revert the commit that added it).
2. Optionally delete `.github/workflows/deploy-production.yml`.

The next push/merge to the configured Vercel production branch will then deploy automatically again
via the Vercel GitHub integration.

### Things not to do

- Don't reconnect/re-authorize the Vercel GitHub app expecting
  deploys — `deploymentEnabled: false` wins over the connection.
- Don't "fix" a missing deploy by merging again; merging never
  deploys now. Push a `v*` tag or run the workflow manually.
- Pausing the Vercel project is **not** the same thing — pausing
  blocks the live production site. Leave the project unpaused.
