#!/bin/bash
# Builds the exact upload directory for the newquip-uat-jan Vercel project from a committed SHA.
# It never deploys, never reads a secret and refuses a directory that is not empty.
#   scripts/newquip-uat-jan/prepare-deploy.sh <commit> <empty-target-dir>
set -euo pipefail
sha=$(git rev-parse --verify "${1:?commit}^{commit}")
out=${2:?target directory}
mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || { echo "refused: $out is not empty" >&2; exit 1; }
git archive "$sha" | tar -x -C "$out"
git show "$sha:scripts/newquip-uat-jan/vercel.json" > "$out/vercel.json"   # no scheduled jobs on UAT
printf '%s\n' "$sha" > "$out/BUILD_SHA"
echo "prepared $sha in $out (link it to newquip-uat-jan, then: vercel deploy --target=preview)"
