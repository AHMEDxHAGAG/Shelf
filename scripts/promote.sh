#!/usr/bin/env bash
# Promote an exact, tested stage snapshot. No tag or deployment is created.
set -euo pipefail
version=${1:?Usage: scripts/promote.sh vX.Y.Z}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected vX.Y.Z" >&2; exit 1; }
git fetch origin stage production --tags
stage=$(git rev-parse origin/stage)
base=$(git rev-parse origin/production)
git merge-base --is-ancestor "$base" "$stage" || { echo "Sync production into stage first" >&2; exit 1; }
package_version() {
  git show "$1:package.json" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version'
}
[[ "v$(package_version "$stage")" == "$version" ]] || { echo "Update the version on stage first" >&2; exit 1; }
previous=$(package_version "$base")
node -e '
  const before = process.argv[1].split(".").map(Number);
  const after = process.argv[2].slice(1).split(".").map(Number);
  const first = before.findIndex((n,i) => n !== after[i]);
  if (first < 0 || before[first] > after[first]) throw Error("Increase the version");
' "$previous" "$version"
if git show-ref --quiet "refs/tags/$version"; then echo "Version already tagged" >&2; exit 1; fi
ci=$(gh run list --workflow ci.yml --branch stage --event push --commit "$stage" --limit 1 --json conclusion --jq '.[0].conclusion')
[[ "$ci" == "success" ]] || { echo "Wait for successful stage CI on $stage" >&2; exit 1; }
tree=$(git rev-parse "$stage^{tree}")
release=$(git commit-tree "$tree" -p "$base" -m "Release Shelf $version" -m "Squashed from stage $stage")
sync=$(git commit-tree "$tree" -p "$stage" -p "$release" -m "Sync $version into stage")
# Both pushes are fast-forwards. Reject concurrent changes to either branch.
git push --atomic --force-with-lease="refs/heads/production:$base" --force-with-lease="refs/heads/stage:$stage" \
  origin "$release:refs/heads/production" "$sync:refs/heads/stage"
echo "Production commit $release. Wait for CI before tagging."
