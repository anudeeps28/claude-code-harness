#!/bin/bash
# get-branch-prs.sh — No code platform configured (loud failure per D16)
# Usage: bash .claude/code-platform/active/get-branch-prs.sh <BRANCH>

source "$(dirname "$0")/../lib/retry.sh"
source "$(dirname "$0")/../lib/auth-check.sh"

echo '{"error": "No code platform configured — PR features need GitHub or Azure Repos. Re-run the installer."}' >&2
exit 1
