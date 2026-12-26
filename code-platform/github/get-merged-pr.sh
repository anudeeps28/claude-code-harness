#!/bin/bash
# get-merged-pr.sh — GitHub code platform adapter
# Usage: bash .claude/code-platform/active/get-merged-pr.sh <BRANCH>
# Lists the merged PRs whose source is that branch; [] when none is merged.
# Output: JSON array [{number, headSha, mergedAt}]

BRANCH=$1

if [ -z "$BRANCH" ] || [[ "$BRANCH" == -* ]]; then
  echo '{"error": "Branch name required. Usage: get-merged-pr.sh <BRANCH>"}' >&2
  exit 1
fi

if ! command -v gh &>/dev/null; then
  echo '{"error": "gh CLI not installed. Install from https://cli.github.com"}' >&2
  exit 1
fi

# Source shared libraries
source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"
check_auth_github

# with_retry reads stderr with the answer, so gh's update notice must not be printed.
export GH_NO_UPDATE_NOTIFIER=1

# A fork's branch of the same name is another branch.
if ! PRS=$(with_retry gh pr list --head "$BRANCH" --state merged --limit 1000 \
  --json number,headRefOid,mergedAt,isCrossRepository \
  --jq '[.[] | select(.isCrossRepository != true) | {number, headSha: .headRefOid, mergedAt}]'); then
  echo '{"error": "The merged PRs of the branch could not be looked up"}' >&2
  exit 1
fi

echo "$PRS"
