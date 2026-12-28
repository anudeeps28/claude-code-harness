#!/bin/bash
# get-branch-prs.sh — Azure Repos adapter
# Usage: bash .claude/code-platform/active/get-branch-prs.sh <BRANCH>
# Lists every PR whose source is that branch, open (active), merged (completed) or closed (abandoned); [] when there is none.
# Output: JSON array [{number, state, headSha, base, createdAt, mergedAt}]

ADO_PROJECT="YOUR_ADO_PROJECT"
ADO_REPO="YOUR_ADO_REPO"

BRANCH=$1

if [ -z "$BRANCH" ] || [[ "$BRANCH" == -* ]]; then
  echo '{"error": "Branch name required. Usage: get-branch-prs.sh <BRANCH>"}' >&2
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

# The rows of one status, under the contract's name for it, without the array's brackets. JMESPath cannot map one value
# to another, so each status is asked for by itself. with_retry reads stderr with the answer, so warnings are switched off.
rows_of() {
  local status=$1 state=$2 merged_at=$3 rows
  rows=$(with_retry az repos pr list \
    --project "$ADO_PROJECT" \
    --repository "$ADO_REPO" \
    --source-branch "$BRANCH" \
    --status "$status" \
    --top 1000 \
    --query "[?forkSource==null].{number: pullRequestId, state: '$state', headSha: lastMergeSourceCommit.commitId, base: targetRefName, createdAt: creationDate, mergedAt: $merged_at}" \
    --output json \
    --only-show-errors) || return 1
  rows=$(printf '%s' "$rows" | tr -d '\r\n')
  rows=${rows#*[}
  rows=${rows%]*}
  # Spaces alone are an empty list.
  if [[ "$rows" == *"{"* ]]; then printf '%s' "$rows"; fi
}

ALL=""
for wanted in 'active open `null`' 'completed merged closedDate' 'abandoned closed `null`'; do
  read -r status state merged_at <<< "$wanted"
  if ! ROWS=$(rows_of "$status" "$state" "$merged_at"); then
    echo '{"error": "The PRs of the branch could not be looked up"}' >&2
    exit 1
  fi
  if [ -n "$ROWS" ]; then ALL="$ALL${ALL:+,}$ROWS"; fi
done

# The contract's base is the branch's name, not its ref.
printf '[%s]\n' "$ALL" | sed -E 's#("base": *)"refs/heads/#\1"#g'
