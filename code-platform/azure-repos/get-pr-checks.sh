#!/bin/bash
# get-pr-checks.sh — Azure Repos adapter
# Usage: bash .claude/code-platform/active/get-pr-checks.sh <PR_ID> [<CHECK_NAME>]
# A check is a job of a build that a build policy of the PR ran; a build policy with no build yet is one
# under its own name. Without a name: a JSON array [{name, state}], state pass, fail, pending or skipped.
# With a name: the log of every job of that name, as text. The jobs of a build of an older commit are pending.
# A reply without the expected shape is an error. Tested against a stub `az` only.
# shellcheck disable=SC2016  # the single-quoted programs are jq's, not the shell's

ADO_PROJECT="YOUR_ADO_PROJECT"

PR=$1
CHECK=$2

fail() {
  echo "{\"error\": \"$1\"}" >&2
  exit 1
}

[[ "$PR" =~ ^[0-9]+$ ]] || fail "PR number required. Usage: get-pr-checks.sh <PR_ID> [<CHECK_NAME>]"
# A pattern, not the whole placeholder: the installer replaces every whole one in this file.
[[ "$ADO_PROJECT" == YOUR_ADO_* ]] && fail "ADO_PROJECT not configured. Run the installer or edit this script directly."
command -v az &>/dev/null || fail "az CLI not installed. Install from https://aka.ms/installazurecli"
command -v jq &>/dev/null || fail "jq is required. Install from https://jqlang.github.io/jq/download/"

# Source shared libraries
source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"
check_auth_ado

checks=$(mktemp) || fail "Could not make a temporary file."
logs=$(mktemp) || fail "Could not make a temporary file."
trap 'rm -f "$checks" "$logs"' EXIT

# --only-show-errors: with_retry reads stderr with stdout, so a warning of a successful call would be in the JSON.
az_json() {
  with_retry az "$@" --output json --only-show-errors
}

# One resource of a build: az_build <resource> <route parameter>...
az_build() {
  local resource=$1
  shift
  az_json devops invoke --area build --resource "$resource" \
    --route-parameters project="$ADO_PROJECT" "$@" --api-version 7.1
}

# Windows jq ends lines with CRLF.
jqr() {
  jq "$@" | tr -d '\r'
  return "${PIPESTATUS[0]}"
}

# The jobs of one build as {name, state, build, log}; an unknown state or result is an error.
JOBS='if (.records | type) != "array" then error("no records") else .records[] end
  | select(.type == "Job")
  | (if .state == "completed" then
       ({succeeded: "pass", failed: "fail", succeededWithIssues: "fail", canceled: "fail", abandoned: "fail",
         skipped: "skipped"}[.result // ""] // error("unknown result"))
     elif .state == "inProgress" or .state == "pending" then "pending"
     else error("unknown state") end) as $state
  | {name: (.name | strings), state: (if $stale then "pending" else $state end), build: $build, log: .log.id}'

build_jobs() {
  local build=$1 policy=$2 doc sha status timeline rows stale=false
  [[ "$build" =~ ^[0-9]+$ ]] || fail "A build policy has a build id that is not a number."
  doc=$(az_json pipelines build show --id "$build" --project "$ADO_PROJECT") || fail "Could not read build $build."
  sha=$(jqr -r '.triggerInfo."pr.sourceSha" // ((.parameters // "{}") | fromjson | ."system.pullRequest.sourceCommitId") // empty' <<<"$doc") \
    || fail "Could not read build $build."
  [ -n "$sha" ] || fail "Cannot tell which commit build $build ran."
  [ "$sha" = "$head" ] || stale=true
  status=$(jqr -r '.status // empty' <<<"$doc") || fail "Could not read build $build."
  [ -n "$status" ] || fail "Cannot tell whether build $build has finished."
  timeline=$(az_build timeline buildId="$build") || fail "Could not read the timeline of build $build."
  rows=$(jq -c --argjson stale "$stale" --argjson build "$build" "$JOBS" <<<"$timeline") \
    || fail "The timeline of build $build does not have the expected shape."
  if [ "$status" = "completed" ]; then
    [ -n "$rows" ] || fail "The timeline of build $build has no jobs."
  elif [[ "$rows" != *'"state":"pending"'* ]]; then
    # An unfinished build may not list every job yet: it stays in the list, under its policy's name.
    jq -n -c --arg name "$policy" '{name: $name, state: "pending", build: null, log: null}' >>"$checks"
  fi
  [ -z "$rows" ] || printf '%s\n' "$rows" >>"$checks"
}

policies=$(az_json repos pr policy list --id "$PR") || fail "Could not list the policies of the PR."
rows=$(jqr -c 'if type != "array" then error("no list") else .[] end
  | select(.configuration.type.displayName == "Build")
  | {status, build: .context.buildId, name: (.configuration.settings.displayName // .context.buildDefinitionName // "Build")}' \
  <<<"$policies") || fail "The policies of the PR do not have the expected shape."
shown=$(az_json repos pr show --id "$PR") || fail "Could not read the PR."
head=$(jqr -r '.lastMergeSourceCommit.commitId // empty' <<<"$shown") || fail "Could not read the PR."
[ -n "$head" ] || fail "Cannot tell the PR's current source commit."

# Read on fd 3, so az cannot swallow the rows.
while IFS= read -r row <&3; do
  [ -n "$row" ] || continue
  build=$(jqr -r '.build // empty' <<<"$row")
  if [ -n "$build" ]; then
    build_jobs "$build" "$(jqr -r '.name' <<<"$row")"
  else
    jq -c '{name, state: (if .status == "notApplicable" then "skipped" else "pending" end), build: null, log: null}' \
      <<<"$row" >>"$checks" || fail "The policies of the PR do not have the expected shape."
  fi
done 3<<<"$rows"

if [ -z "$CHECK" ]; then
  jq -s -c 'map({name, state})' "$checks"
  exit
fi

found=$(jqr -r --arg name "$CHECK" 'select(.name == $name) | "\(.build // "-") \(.log // "-")"' "$checks") \
  || fail "Could not look up the check."
[ -n "$found" ] || fail "The PR has no check of that name."
# The download goes to a file of its own: with_retry prints back whatever a failed call wrote to stdout,
# and CI log text is data that must reach neither stream.
part=$(mktemp) || fail "Could not make a temporary file."
trap 'rm -f "$checks" "$logs" "$part"' EXIT
fetch_log() {
  az devops invoke --area build --resource logs \
    --route-parameters project="$ADO_PROJECT" buildId="$1" logId="$2" --api-version 7.1 \
    --output json --only-show-errors >"$part"
}

# Collected first, so a failed lookup prints no part of a log.
while read -r build log <&3; do
  [[ "$build" != "-" && "$log" != "-" ]] || fail "A check of that name has no log."
  with_retry fetch_log "$build" "$log" >/dev/null || fail "Could not read the log of the check."
  jqr -r 'if (.value | type) == "array" then .value[] else error("no lines") end' <"$part" >>"$logs" \
    || fail "The log of the check does not have the expected shape."
done 3<<<"$found"
cat "$logs"
