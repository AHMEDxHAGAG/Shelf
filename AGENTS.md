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

### Ship a release

Target `stage` for development. Follow [the release guide](docs/RELEASING.md) to promote a green commit with `scripts/promote.sh vX.Y.Z`. This creates one versioned production commit and syncs it into stage. A promotion leaves the running site unchanged.

Only push the matching version tag when asked to deploy. For manual deploys select `production` or its release tag. Verify the workflow summary and the live health endpoint after deployment.

```bash
curl -fsS https://shelf-blush-tau.vercel.app/api/v1/health
```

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
