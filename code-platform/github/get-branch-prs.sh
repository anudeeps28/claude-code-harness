#!/bin/bash
# get-branch-prs.sh — GitHub code platform adapter
# Usage: bash .claude/code-platform/active/get-branch-prs.sh <BRANCH>
# Lists every PR whose source is that branch, open, merged or closed; [] when there is none.
# Output: JSON array [{number, state, headSha, base, createdAt, mergedAt}]

BRANCH=$1

if [ -z "$BRANCH" ] || [[ "$BRANCH" == -* ]]; then
  echo '{"error": "Branch name required. Usage: get-branch-prs.sh <BRANCH>"}' >&2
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
if ! PRS=$(with_retry gh pr list --head "$BRANCH" --state all --limit 1000 \
  --json number,state,headRefOid,baseRefName,createdAt,mergedAt,isCrossRepository \
  --jq '[.[] | select(.isCrossRepository != true) | {number, state: (.state | ascii_downcase), headSha: .headRefOid, base: .baseRefName, createdAt, mergedAt}]'); then
  echo '{"error": "The PRs of the branch could not be looked up"}' >&2
  exit 1
fi

echo "$PRS"
