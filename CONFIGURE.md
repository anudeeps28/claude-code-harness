# Manual Configuration

The installer (`install/install.js`) handles all of this automatically. Use this doc only if you need to change values after install, or if the installer didn't fill something in.

> **Tip:** You rarely need to edit by hand. Every value below can be passed to the installer as a flag (e.g. `--name`, `--project-name`, `--org`), which works with `--yes` for a fully non-interactive install. Run `node install/install.js --help` for the full list. The installer names the flags of any values left as placeholders; for missing Azure DevOps values it also prints the `--update` command that sets them. Running the installer again for any other value needs every flag you used before as well.

---

## Tracker modes

The harness supports three modes for tracking work. You choose one at install time.

| Mode | What it means | `tracker` field | `trackerMirror` |
|---|---|---|---|
| **Local** | Tasks live as markdown files in `tasks/issues/`. No external accounts needed. | `local` | *(absent)* |
| **Tracker** | An external tracker (GitHub Issues, ADO, or Todoist) is the single source of truth. No local task files. | `github` / `ado` / `todoist` | `false` or absent |
| **Both** | External tracker is canonical, plus a local `todo.md` mirror the harness regenerates automatically. | `github` / `ado` / `todoist` | `true` |

The mode is stored in `.claude/.harness-manifest.json` (the `tracker` and `trackerMirror` fields). There is no separate "mode" field — the mode is derived: `tracker=local` → local mode; external tracker + `trackerMirror=true` → both mode; external tracker without mirror → tracker mode.

### What the installer asks

**"Where should your task list live?"** — three options in plain English:

1. **Local files** — tasks live as markdown in `tasks/issues/`, private to this machine
2. **An external tracker** — GitHub Issues, Azure DevOps, or Todoist as the single source of truth
3. **Both** — external tracker as the source of truth, plus a local `todo.md` mirror

If you pick option 2 or 3, a follow-up asks which external tracker (GitHub, ADO, or Todoist).

**"Where do your pull requests live?"** — three options, independent of the task tracker:

1. GitHub / GitHub Enterprise
2. Azure Repos
3. Nowhere / none

This sets the `codePlatform` field in the manifest and installs the corresponding `code-platform/active/` adapter (6 pull-request scripts). The `none` backend fails loudly if you try `/babysit-pr` without a platform.

### `--yes` defaults (non-interactive installs)

| Scenario | Task mode default | Code platform default |
|---|---|---|
| **Fresh install** | `local` (no accounts needed) | Auto-detected from `git remote`: contains `github.com` → `github`, else `none` |
| **Update crossing** (first `--update` after upgrading to v3) | `both` (preserves existing tracker + adds mirror) | Same auto-detection |

### Managed `.gitignore` block

The installer appends a sentinel-delimited block to your `.gitignore`:

```
# >>> claude-code-harness managed -- do not edit inside this block >>>
tasks/issues/
tasks/todo.md
tasks/lessons.md
tasks/pr-queue.md
tasks/flags-and-notes.md
tasks/people.md
tasks/admin.md
tasks/tracker-config.md
tasks/sprint*.md
tasks/stories/
tasks/features/
tasks/sessions*.jsonl*
tasks/metrics*.jsonl*
_prototype/
grill-summary.md
operator-state.md
# <<< claude-code-harness managed <<<
```

The block is idempotent — re-running the installer replaces an existing block in place, and `--update` refreshes it too, so an older install gains new entries (such as `tasks/features/`). The list above matches `MANAGED_GITIGNORE_ENTRIES` in `install/install.js`. The manifest (`.claude/.harness-manifest.json`) is a committed file and is **not** in this block.

If your repo's own `.gitignore` rules hide the manifest (e.g. a blanket `.claude/` ignore), the installer prints the offending rule and suggests a fix — but never edits rules outside the managed block.

### Switching modes later

Re-run the installer and pick a different mode. Open items from the old mode are offered to the new backend one by one via `/sync-tracker --import-backup` — you approve each before it's created. The source file is never deleted automatically.

### The update crossing (existing installs)

The first `--update` that crosses into v3 does three things:

1. **Archives** your old `todo.md` to `tasks/todo-manual-backup.md` (unconditional rename, no parsing)
2. **Asks** which mode you want (`--yes` defaults to **both**) and records it in the manifest
3. **Detects** task files already committed to git (`git ls-files` check), prints the exact `git rm --cached` commands and a warning that untracking removes files from teammates' clones — but **never touches the git index itself**

On the next session start, if `todo-manual-backup.md` exists, the sync hook mentions it and suggests `/sync-tracker --import-backup` for assisted item-by-item import.

---

## Placeholders reference

The **Flag** column is what to pass to the installer (paired with `--yes` for non-interactive installs) instead of editing files by hand.

| Placeholder | Installer flag | What to set it to | Pack |
|---|---|---|---|
| `YOUR_NAME` | `--name` | Your first name (e.g. `Alex`) | Both |
| `YOUR_PROJECT_NAME` | `--project-name` | Human-readable project name (e.g. `my-api`) | Both |
| `YOUR_PROJECT_ROOT` | _(auto)_ | Absolute path to your project — derived from `--project` | Both |
| `YOUR_ADO_PROJECT` | `--ado-project` | Your ADO project name | Both (ADO tracker or Azure Repos) |
| `YOUR_ADO_REPO` | `--ado-repo` | Your ADO repository name | Both (Azure Repos) |
| `YOUR_ADO_ORG_PATH` | `--ado-org-path` | Sprint IterationPath prefix (e.g. `MyProject`). Like the two above, it cannot hold `"`, `$`, a backtick, a line break or `YOUR_`, or end with a backslash | Both (ADO tracker) |
| `YOUR_TODOIST_PROJECT` | `--todoist-project` | Your Todoist project name | Todoist tracker |
| `YOUR_ORG` | `--org` | Org / company short name (used in skill prompts as "the X codebase") | Enterprise |
| `YOUR_LEAD_DEV` | `--lead-dev` | Lead developer name (for blockers) | Enterprise |
| `YOUR_INFRA_PERSON` | `--infra-person` | Infrastructure/cloud person | Enterprise |
| `YOUR_DEVOPS_PERSON` | `--devops-person` | CI/CD/deployments person | Enterprise |
| `YOUR_QA_PERSON` | `--qa-person` | QA/UAT person | Enterprise |
| `YOUR_HARNESS_REPO_PATH` | `--local` / `--repo-url` | Where `/improve-harness` points for the harness source: the `--local` clone path if set, else the repo URL. No persistent clone is required — updates fetch on demand (see [Update channel](#update-channel)). | Both |
| `CLAUDE_HARNESS_WORK_ROOT` | `--work-root` | Env var in `settings.json` consumed by `catalog-skills.js` — folder containing all your projects | Global install only |

---

## Find and replace

**Mac/Linux:**
```bash
find /path/to/.claude -type f | xargs sed -i 's|YOUR_NAME|Alex|g'
```

**Windows (PowerShell):**
```powershell
Get-ChildItem "C:\path\to\.claude" -Recurse -File | ForEach-Object {
  (Get-Content $_.FullName) -replace 'YOUR_NAME', 'Alex' | Set-Content $_.FullName
}
```

---

## Hook wiring (settings.json)

If settings.json is missing or needs to be rebuilt, this is the template. Replace `HOOKS_PATH` with the absolute path to your `.claude/hooks/` folder.

**Global install** — `HOOKS_PATH` = `~/.claude/hooks`
**Project install** — `HOOKS_PATH` = `/path/to/project/.claude/hooks`

```json
{
  "env": {
    "CLAUDE_HARNESS_WORK_ROOT": "/path/to/your/projects"
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write",
        "hooks": [
          { "type": "command", "command": "node \"HOOKS_PATH/safety-check.js\"" }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          { "type": "command", "command": "node \"HOOKS_PATH/catalog-trigger.js\"" },
          { "type": "command", "command": "node \"HOOKS_PATH/drift-check.js\"" },
          { "type": "command", "command": "node \"HOOKS_PATH/todo-render-trigger.js\"" }
        ]
      }
    ],
    "PreCompact": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node \"HOOKS_PATH/pre-compact.js\"" }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node \"HOOKS_PATH/session-start-msg.js\"" },
          { "type": "command", "command": "node \"HOOKS_PATH/session-router.js\"" },
          { "type": "command", "command": "node \"HOOKS_PATH/tracker-sync.js\" start" }
        ]
      }
    ],
    "SessionEnd": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node \"HOOKS_PATH/session-log.js\"" },
          { "type": "command", "command": "node \"HOOKS_PATH/tracker-sync.js\" end" }
        ]
      }
    ]
  }
}
```

---

## `.harness-manifest.json`

Written automatically by the installer at `<target>/.claude/.harness-manifest.json`. This is a **committed** file — it is not gitignored. Used by `/update-harness`, hooks, and skills to determine the active mode and tracker.

| Field | Type | Description |
|---|---|---|
| `schemaVersion` | `number` | Manifest format version (currently `2`) |
| `harnessVersion` | `string` | Harness version at install/update time (from `VERSION`) |
| `installMode` | `"global"` \| `"project"` | How the harness was installed |
| `workflowPack` | `"solo"` \| `"enterprise"` | Which workflow pack was chosen |
| `tracker` | `"github"` \| `"ado"` \| `"todoist"` \| `"local"` | Active tracker adapter |
| `trackerMirror` | `boolean` | Present and `true` only in "both" mode. Absent otherwise. |
| `codePlatform` | `"github"` \| `"azure-repos"` \| `"none"` | Where PRs live (independent of tracker) |
| `prdMode` | `string` | PRD output mode (`file`, `tracker`, `both-file-canonical`, `both-tracker-canonical`) |
| `answers` | `object` | All personalization values collected during install |
| `update` | `object` | Fetch-on-demand update config (schemaVersion 2+). Replaces the old `answers.harnessRepoPath` clone pointer. |
| `update.repoUrl` | `string` | Where to fetch the harness from (a fork URL for forks). Never holds a login: the installer takes one out. The user name of an ssh URL (`ssh://name@host/…`, `name@host:…`) stays, so never put a token there |
| `update.channel` | `"latest"` \| `"pinned"` \| `"local"` | How `/update-harness` resolves the source |
| `update.pinnedVersion` | `string` \| `null` | The version tag when `channel` is `"pinned"` |
| `update.localPath` | `string` \| `null` | A local clone path when `channel` is `"local"` (harness development / offline) |
| `installedFiles` | `string[]` | Relative paths of every file the harness wrote. Your own files are never listed |
| `fingerprints` | `object` | The sha256 of each of those files, and of `settings.json.bak`, as it was written. A file that no longer matches is one you edited: an update keeps a copy of it in `~/.claude/.harness-kept/` before replacing it |
| `fingerprintsAt` | `string` | The `updatedAt` the fingerprints belong to. When the two differ, an older installer changed the files and the fingerprints are not trusted |
| `installedAt` | `string` | ISO timestamp of first install |
| `updatedAt` | `string` | ISO timestamp of most recent update |

The manifest is the **only** home for tracker mode and code platform flags. `tasks/tracker-config.md` keeps only personal pointers (Todoist project name, sprint naming conventions, resource names).

<a id="update-channel"></a>
**Update channel.** `/update-harness` keeps **no persistent clone**. It reads `update`, fetches the
source on demand (shallow clone to a temp dir, discarded after), applies, and cleans up. Default is
`latest` (newest `main`). Pin a version with `--pin <version>`, return to latest with `--latest`, or
point at a local clone with `--local <path>` — at install time or with `--update`. For a private fork, log in with
git's own login (a credential helper, or `gh auth setup-git`); a token in `--repo-url` is neither used nor stored, except in the
user name of an ssh URL, where it cannot be told from a name: never put one there. Write an `@` in the path of a URL as
`%40` when the installer says it may be a login. `--pin`, `--latest` and `--local` keep the recorded repo URL.

To manually edit after install (e.g. switch to a pinned version):

```bash
# Edit the manifest directly — it's plain JSON
vim ~/.claude/.harness-manifest.json
```

---

## Task files

The installer creates a `tasks/` folder from templates for project installs. All task data is per-developer and gitignored.

In **local mode**, tasks also appear in `tasks/issues/` (one markdown file per task). `tasks/todo.md` is auto-generated from those files and should never be hand-edited.

```
tasks/
├── todo.md             ← auto-generated task dashboard (never hand-edit)
├── issues/             ← one file per task, local mode only (e.g. issues/42.md)
├── lessons.md          ← git rules, known fixes, Code Rabbit patterns
├── notes.md            ← session narrative, scratchpad
├── pr-queue.md         ← branch map, PR status, merge order
├── flags-and-notes.md  ← blockers, things waiting on people/systems
└── sprintN.md          ← current sprint task list (e.g. sprint7.md)
```

Optional:
```
tasks/
├── people.md           ← team mode: per-person status
├── admin.md            ← team mode: meetings, emails, coordination
└── tracker-config.md   ← personal pointers: Todoist project, resource names
```

---

## Building with `/implement`

`/implement` is the one build skill in both packs. It reads the item's type from the tracker:

| You run | It builds |
|---|---|
| `/implement 40` on a **Feature** | every story, one after another, in one Feature worktree (`<repo>-f40`) on the Feature branch, then one review panel, Prove it, and one PR from `feature/40-<slug>` |
| `/implement 42` on a story or bug **with** a parent Feature | asks whether you meant the Feature |
| `/implement 42 --standalone` on a story or bug **without** one | that one item, on its own branch |
| `/implement --resume <id>` | carries on a stopped run from its saved step — a story or a Feature |

Every build stops once, at its **plan gate** — the plan, how each requirement line of the source
document is covered, and every open question with a recommended answer — then runs straight to the
PR. `--step` brings back a stop after every phase; `--autonomous` lets a gate with nothing to ask
(an interface change always counts) approve itself.

Four sections of `tasks/lessons.md` (`tasks/notes.md` on the solo pack) drive it — fill them in once:

- **Test Commands** — build, unit and integration tests, and `Migrate forward:` (a throwaway database
  at main with this branch's migrations applied; the architect reviewer runs it).
- **Observe** — how the Demo is seen: test environment only, the start and screenshot commands, the
  read-only API and database, the *names* of their credential variables (never the values), and the
  e2e command. `/implement` checks the item's Demo against it before planning.
- **Feature runs** — `worktree-size-gb` (default 3, used for the disk check: the Feature
  worktree plus the Prove-it copy) and `verify-lock` (default per-story, no lock; `global` if Features
  running side by side share a port, a database, Docker or a global cache). Stories run one at a time,
  so there is no width setting.
- **Worktree setup** — the gitignored files each new worktree needs, and its restore commands.

On the **enterprise** pack (`workflowPack: enterprise` in `.claude/.harness-manifest.json`),
`/implement` also passes the latest `tasks/sprint*.md` to its understand step, plans one task per
tracker child task, and updates the sprint file's Master Status Table when it opens the PR.

---

## Verification

After setup, open a new Claude Code session and run:

```
/implement 1234
```

If Claude reads your lessons.md, reads the item, and stops at its plan gate — the plan, the coverage of
any source requirement lines, and its open questions — you're good.
