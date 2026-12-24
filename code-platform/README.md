# Code Platform Adapters

The **code platform** adapter layer handles pull request operations: fetching, replying to, and resolving review comments, and listing the merged PRs of a branch. This is independent of the task tracker (where issues/tasks live).

## Interface

**Inputs:** Skills, and the worker for `get-merged-pr.sh`, run `code-platform/active/<script>` (the installer copies the chosen platform there): `get-pr-review-threads.sh <PR_ID>`, `reply-pr-thread.sh <PR_ID> <THREAD_ID> "<text>"` (pass the numeric `id`), `resolve-pr-thread.sh <PR_ID> <THREAD_ID>` (pass the `threadId`), `get-merged-pr.sh <BRANCH>`. Needs `gh` (GitHub) or `az` with the `az devops` extension (Azure Repos).

**Outputs:** `get-pr-review-threads.sh` prints the unresolved threads as a JSON array `[{id, threadId, file, line, content, author}]`; `get-merged-pr.sh` prints the merged PRs whose source is that branch as a JSON array `[{number, headSha, mergedAt}]`, `[]` when none is merged (an open or closed-unmerged PR is not listed); the other two print nothing special on success. Exit code 0 on success; on failure a non-zero exit with `{"error": "..."}` on stderr. The `none` platform fails every script this way.

**Callable parts:** The four scripts above under `code-platform/active/`, and the shared shell libraries in `code-platform/lib/` that they source (`retry.sh`, `auth-check.sh`). The platform folders `azure-repos/`, `github/` and `none/` hold the scripts the installer copies to `code-platform/active/`. No other module requires a JavaScript file from this module.

**Never breaks:** Every platform implements the same four scripts with the same arguments and output schema. With no platform configured the scripts fail loudly rather than do nothing, so `/babysit-pr` never appears to succeed while doing nothing. A failed lookup is never printed as an empty list.

---

## How it works

```
.claude/
└── code-platform/
    └── active/          ← installed by the installer from your chosen platform
        ├── get-pr-review-threads.sh
        ├── reply-pr-thread.sh
        ├── resolve-pr-thread.sh
        └── get-merged-pr.sh
```

Skills (e.g. `/babysit-pr`), and the worker for `get-merged-pr.sh`, call `code-platform/active/<script>`. The installer copies the right adapter there at setup time.

---

## Supported platforms

| Platform | Folder | CLI required |
|---|---|---|
| GitHub / GitHub Enterprise | `code-platform/github/` | `gh` |
| Azure Repos | `code-platform/azure-repos/` | `az` + `az devops` extension |
| None | `code-platform/none/` | — (all scripts fail loudly) |

---

## Script interface

Every adapter implements **4 scripts** with identical signatures:

| Script | Args | What it returns |
|---|---|---|
| `get-pr-review-threads.sh` | `<PR_ID>` | All unresolved review threads: JSON array `[{id, threadId, file, line, content, author}]` |
| `reply-pr-thread.sh` | `<PR_ID> <THREAD_ID> "<text>"` | Posts a reply to a review thread |
| `resolve-pr-thread.sh` | `<PR_ID> <THREAD_ID>` | Marks a review thread as resolved |
| `get-merged-pr.sh` | `<BRANCH>` | The merged PRs of that branch: JSON array `[{number, headSha, mergedAt}]` |

### Output schema for `get-pr-review-threads.sh`

```json
[
  {
    "id": 123456789,
    "threadId": "PRRC_kwDO...",
    "file": "src/MyService.cs",
    "line": 42,
    "content": "Consider null check here.",
    "author": "coderabbitai"
  }
]
```

**Which ID goes where:**

| Script | Pass this field | Example value |
|---|---|---|
| `reply-pr-thread.sh` | `id` (numeric) | `123456789` |
| `resolve-pr-thread.sh` | `threadId` (node/thread ID) | `PRRC_kwDO...` |

---

## `none` backend

When no code platform is configured, all 4 scripts exit non-zero with a clear error message directing the user to re-run the installer. This prevents silent no-ops that would make `/babysit-pr` appear to succeed while doing nothing.

---

## Shared libraries (`lib/`)

All code-platform scripts source shared utilities from `code-platform/lib/`:

| Library | Purpose |
|---|---|
| `lib/retry.sh` | Exponential backoff wrapper (same as `trackers/lib/retry.sh`) |
| `lib/auth-check.sh` | Token staleness check (same as `trackers/lib/auth-check.sh`) |

---

## Adding a new platform

Create a folder under `code-platform/` with all 4 scripts. Each must:
- Accept the same arguments as the interface above
- Exit with code 0 on success, non-zero on failure
- Print errors as `{"error": "..."}` to stderr
- Source `../lib/retry.sh` and `../lib/auth-check.sh`
- Return the standard output schemas from `get-pr-review-threads.sh` and `get-merged-pr.sh`
- In `get-merged-pr.sh`, list only PRs from the repository itself (not from a fork), and never print a failed lookup as `[]`

Then add it as an option in `install/install.js`.
