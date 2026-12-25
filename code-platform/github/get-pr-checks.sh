#!/bin/bash
# get-pr-checks.sh — GitHub code platform adapter
# Usage: bash .claude/code-platform/active/get-pr-checks.sh <PR_ID> [<CHECK_NAME>]
# Without a name: the PR's CI checks as a JSON array [{name, state}], state pass, fail, pending or skipped;
# [] when GitHub reports none. With a name: the log of every check of that name, as text.
# shellcheck disable=SC2016  # the single-quoted programs are jq's, not the shell's

PR=$1
export CHECK_NAME=$2

fail() {
  echo "{\"error\": \"$1\"}" >&2
  exit 1
}

[[ "$PR" =~ ^[0-9]+$ ]] || fail "PR number required. Usage: get-pr-checks.sh <PR_ID> [<CHECK_NAME>]"
command -v gh &>/dev/null || fail "gh CLI not installed. Install from https://cli.github.com"

# Source shared libraries
source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"
check_auth_github

err=$(mktemp) || fail "Could not make a temporary file."
log=$(mktemp) || fail "Could not make a temporary file."
trap 'rm -f "$err" "$log"' EXIT

# gh's own buckets. A state not named here is pending, never pass.
STATES='map({name, state: (.state as $s
  | if $s == "SUCCESS" then "pass"
    elif $s == "SKIPPED" or $s == "NEUTRAL" then "skipped"
    elif $s == "FAILURE" or $s == "ERROR" or $s == "TIMED_OUT" or $s == "ACTION_REQUIRED" or $s == "CANCELLED" then "fail"
    else "pending" end)})'
# The job id of each check of the name; "none" for a check that is not a job.
JOBS='map(select(.name == env.CHECK_NAME) | ((.link // "") | capture("/job/(?<id>[0-9]+)") | .id) // "none")'

# gh exits 1 when a check failed and 8 when one is pending, with the list still printed.
list_checks() {
  local out code
  out=$(gh pr checks "$PR" --json name,state,link --jq "$1" 2>"$err")
  code=$?
  case "$code:$out" in
    0:\[* | 1:\[* | 8:\[*) printf '%s\n' "$out"; return 0 ;;
  esac
  if grep -q "no checks reported" "$err"; then echo '[]'; return 0; fi
  cat "$err" >&2
  return 1
}

if [ -z "$CHECK_NAME" ]; then
  with_retry list_checks "$STATES" || fail "Could not list the checks of the PR."
  exit 0
fi

jobs=$(with_retry list_checks "$JOBS") || fail "Could not list the checks of the PR."
[[ "$jobs" == *none* ]] && fail "A check of that name is not a GitHub Actions job, so it has no log."
ids=$(grep -oE '[0-9]+' <<<"$jobs")
[ -n "$ids" ] || fail "The PR has no check of that name."

# The download goes to a file of its own: with_retry prints back whatever a failed call wrote to stdout,
# and CI log text is data that must reach neither stream.
part=$(mktemp) || fail "Could not make a temporary file."
trap 'rm -f "$err" "$log" "$part"' EXIT
fetch_log() { gh run view --job "$1" --log >"$part"; }

# Collected first, so a failed lookup prints no part of a log.
for id in $ids; do
  with_retry fetch_log "$id" >/dev/null || fail "Could not read the log of the check."
  cat "$part" >>"$log"
done
cat "$log"
