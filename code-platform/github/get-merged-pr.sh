#!/bin/bash
# get-merged-pr.sh — GitHub code platform adapter
# Usage: bash .claude/code-platform/active/get-merged-pr.sh <BRANCH>
# Lists the merged PRs whose source is that branch. An open or closed-unmerged PR is not listed.
# Output: JSON array [{number, headSha, mergedAt}]; [] when none is merged.

BRANCH=$1

if [ -z "$BRANCH" ]; then
  echo '{"error": "Branch required. Usage: get-merged-pr.sh <BRANCH>"}' >&2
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

# --head matches the branch name only, so a fork's PR from a branch of the same name is filtered out.
if ! with_retry gh pr list --state merged --head "$BRANCH" \
  --json number,headRefOid,mergedAt,isCrossRepository \
  --jq 'map(select(.isCrossRepository | not) | {number, headSha: .headRefOid, mergedAt})'; then
  echo '{"error": "Could not list the merged PRs of the branch."}' >&2
  exit 1
fi
