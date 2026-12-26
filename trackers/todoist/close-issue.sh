#!/bin/bash
# close-issue.sh — Todoist adapter
# Usage: bash .claude/trackers/active/close-issue.sh <TASK_ID> ["<reason>"]
# Completes the specified task (td has no "close"; complete is the verb).
# If a reason is given, it is recorded as a comment first.
# A Feature card is created uncompletable (a leading "* " in its title, no checkbox). td exits 0 on
# such a card without completing it, so the star is removed first. A Feature with an open sub-task
# is refused: completing it in Todoist would complete the sub-tasks too.

set -o pipefail

TASK_ID="${1:-}"
REASON="${2:-}"

if [ -z "$TASK_ID" ]; then
  echo '{"error": "Usage: close-issue.sh <TASK_ID> [\"<reason>\"]"}' >&2
  exit 1
fi

TD="${TODOIST_CLI:-td}"

if ! command -v "$TD" &>/dev/null; then
  echo '{"error": "Todoist CLI (td) not found. Install it or set TODOIST_CLI."}' >&2
  exit 1
fi

source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"
check_auth_todoist

fail() {
  echo "{\"error\": \"$1\"}" >&2
  exit 1
}

TASK_JSON=$(with_retry "$TD" task view "id:${TASK_ID}" --json) || fail "Failed to fetch task ${TASK_ID}"
STARRED=$(echo "$TASK_JSON" | jq -r '.isUncompletable == true' | tr -d '\r') || fail "Could not read task ${TASK_ID}"
TITLE=""

if [ "$STARRED" = "true" ]; then
  TITLE=$(echo "$TASK_JSON" | jq -r '.content' | tr -d '\r')
  OPEN_CHILDREN=$(with_retry "$TD" task list --parent "id:${TASK_ID}" --json | jq '(.results? // .) | length' | tr -d '\r') \
    || fail "Could not read the sub-tasks of ${TASK_ID}, so it was not closed"
  if [ "$OPEN_CHILDREN" != "0" ]; then
    fail "Task ${TASK_ID} is a Feature with ${OPEN_CHILDREN:-an unknown number of} open sub-task(s), so it was not closed"
  fi
fi

if [ -n "$REASON" ] && [ "$REASON" != "completed" ]; then
  with_retry "$TD" comment add "id:${TASK_ID}" --content "Closed: $REASON" >/dev/null 2>&1 || true
fi

if [ "$STARRED" = "true" ]; then
  # The star is both the flag and the leading "* ": the API refuses to change one without the other.
  with_retry "$TD" task update "id:${TASK_ID}" --content "${TITLE#\* }" --completable >/dev/null \
    || fail "Could not make task ${TASK_ID} completable, so it was not closed"
fi

OUTPUT=$(with_retry "$TD" task complete "id:${TASK_ID}")
if [ $? -ne 0 ] || [[ "$OUTPUT" == *uncompletable* && "$OUTPUT" != Completed* ]]; then
  if [ "$STARRED" = "true" ]; then
    with_retry "$TD" task update "id:${TASK_ID}" --content "$TITLE" --uncompletable >/dev/null \
      || echo "Task ${TASK_ID} lost its star and is still open; put it back by hand" >&2
  fi
  fail "Failed to complete task ${TASK_ID}"
fi

echo "Completed task ${TASK_ID}"
