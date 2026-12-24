#!/bin/bash
# get-merged-pr.sh — Azure Repos adapter
# Usage: bash .claude/code-platform/active/get-merged-pr.sh <BRANCH>
# Lists the merged (completed) PRs whose source is that branch. An active or abandoned PR is not listed.
# Output: JSON array [{number, headSha, mergedAt}]; [] when none is merged.

ADO_PROJECT="YOUR_ADO_PROJECT"
ADO_REPO="YOUR_ADO_REPO"

BRANCH=$1

if [ -z "$BRANCH" ]; then
  echo '{"error": "Branch required. Usage: get-merged-pr.sh <BRANCH>"}' >&2
  exit 1
fi

# A pattern, not the whole placeholder: the installer replaces every whole one in this file.
if [[ "$ADO_PROJECT" == YOUR_ADO_* ]]; then
  echo '{"error": "ADO_PROJECT not configured. Run the installer or edit this script directly."}' >&2
  exit 1
fi

if [[ "$ADO_REPO" == YOUR_ADO_* ]]; then
  echo '{"error": "ADO_REPO not configured. Run the installer or edit this script directly."}' >&2
  exit 1
fi

if ! command -v az &>/dev/null; then
  echo '{"error": "az CLI not installed. Install from https://aka.ms/installazurecli"}' >&2
  exit 1
fi

# Source shared libraries
source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"
check_auth_ado

# --only-show-errors: with_retry reads stderr with stdout, so a warning of a successful call would be in the JSON.
if ! with_retry az repos pr list \
  --project "$ADO_PROJECT" \
  --repository "$ADO_REPO" \
  --source-branch "$BRANCH" \
  --status completed \
  --query "[].{number:pullRequestId, headSha:lastMergeSourceCommit.commitId, mergedAt:closedDate}" \
  --output json \
  --only-show-errors; then
  echo '{"error": "Could not list the merged PRs of the branch."}' >&2
  exit 1
fi
