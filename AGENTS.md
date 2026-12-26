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
  pushes to `main` — it only tests/lints, it never deploys.
- Production deploys happen **only** through
  `.github/workflows/deploy-production.yml`, triggered by:
  1. pushing a version tag matching `v*`, or
  2. manually running the workflow from the repo's **Actions** tab
     ("Deploy Production (manual / tag)" → Run workflow).

### Ship a release (tag flow)

```bash
git checkout main && git pull          # be on the commit you want to ship
git tag v2026.12.25                    # any tag starting with "v"
git push origin v2026.12.25
```

That push starts the deploy workflow, which runs
`vercel deploy --prod --yes` (remote Vercel build, avoiding `--prebuilt`
Go bootstrap symlink issues). The deployed URL is printed in the
workflow run summary. Verify afterwards:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://shelf-blush-tau.vercel.app/api/v1/health   # expect 200
```

Notes:

- Tag a commit that is already on `main` (or any ref) — the tag, not
  the branch, is the release pointer.
- Deleting/re-pushing the same tag re-deploys that commit.
- A manual workflow run deploys the ref you pick in the Actions UI
  (default `main`) — use a tag when you want a named, reproducible
  release.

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

The next push/merge to `main` will then deploy automatically again
via the Vercel GitHub integration.

### Things not to do

- Don't reconnect/re-authorize the Vercel GitHub app expecting
  deploys — `deploymentEnabled: false` wins over the connection.
- Don't "fix" a missing deploy by merging again; merging never
  deploys now. Push a `v*` tag or run the workflow manually.
- Pausing the Vercel project is **not** the same thing — pausing
  blocks the live production site. Leave the project unpaused.
