# Git Worktree Workflow — Harness Rule

This file teaches the AI harness (Claude Code, Cursor, Aider, Cline, Continue, etc.) how to work with git worktrees so multiple branches can be developed in parallel — one folder, one branch, one AI terminal per active piece of work.

**Location:** This file lives at `.claude/rules/git-worktrees.md` (installed by the harness alongside `.claude/skills/`, `.claude/agents/`, `.claude/hooks/`).
**To activate:** add a line `@.claude/rules/git-worktrees.md` to the project's `CLAUDE.md`.
**To opt out:** comment that line out (`# @.claude/rules/git-worktrees.md`) — sticks forever, no other change needed.
**Stack-agnostic:** project-specific restore commands and gitignored files come from `tasks/lessons.md` (or `tasks/notes.md` in the solo pack), not from this file.

---

## Core Principle

**1 worktree = 1 folder = 1 branch = 1 AI terminal context.** For a Feature run this reads: **one Feature = one worktree = one branch = one session** (ADR-0006).

A Feature session runs from the home folder (as the factory's `work-feature` runs from its clone), never edits code there, and writes only its own `tasks/` folders, so several Feature sessions may share the home folder. A standalone run builds in the folder it runs in, so it is still one per folder.

The home folder is pinned to `main` (or the project's default branch). Every feature, fix, or PR-review lives in its own sibling folder named `<repo>-<short-name>`. A standalone branch's worktree gets its own terminal; a Feature worktree is driven from a session in the home folder and has no terminal of its own. Either way: no stash/checkout dance, no cross-contamination between in-flight work.

---

## When to Create a Worktree vs. Continue in an Existing One

**Create a new worktree when** the work:
- Will live on its own branch and produce its own PR
- Needs to coexist with other in-flight work
- Forks from `main` (or another base branch)
- Is a teammate's PR you need to build/test locally

**Continue in the existing worktree (or home folder) when** the work:
- Is a continuation of an active branch already checked out somewhere
- Is a tiny edit on the branch you're currently on
- Is read-only exploration / answering questions about code

**Decision flow when the user starts a task:**
1. Ask: is this a new branch, or continuation of an existing one?
2. New → propose a worktree (state path + branch name in plain English, get OK before creating).
3. Continuation → identify which existing worktree owns the branch; switch terminals, don't create.

**Always confirm before creating.** Never create a worktree without an explicit "yes" from the user. The user may also pre-authorize via a session instruction like "always create worktrees for new branches" — in that case, skip the per-task confirmation but still announce path + branch before running the command.

---

## Naming Convention

- Branch: `feature/<issue>-<slug>` or `fix/<issue>-<slug>` or `chore/<slug>`
- Worktree folder: `<repo-folder-name>-<issue-or-slug>`, sibling of the home folder
- Examples:
  - Branch `feature/10299-sql-path-accuracy` → folder `<repo>-10299/`
  - Branch `fix/embedding-port` → folder `<repo>-embedding-port/`

Keep folder names short. Issue numbers are usually enough when they exist.

---

## Creating a Worktree

**For a NEW branch (most common):**
```
git worktree add <sibling-path> -b <branch-name> main
```
This creates `<branch-name>` from main's tip and checks it out into `<sibling-path>`. Substitute `master` if that is the project's default branch.

**For an EXISTING branch (e.g., picking up a teammate's PR or migrating in-flight work):**
```
git worktree add <sibling-path> <existing-branch-name>
```

**After creating, do these steps in the new folder:**
1. Copy gitignored config files from the home folder (the list lives in `tasks/lessons.md` under "Worktree setup" — if that section is absent, ask the user).
2. Run package restore so the project builds. The exact commands also live in `tasks/lessons.md` (e.g., `npm install`, `dotnet restore`, `pip install -r requirements.txt`, `go mod download`, `bundle install`). If `lessons.md` doesn't list them, ask the user once and then add the answer to `lessons.md`.
3. For a standalone branch, the user opens a NEW AI terminal in the new folder — that terminal becomes the dedicated context for this branch. A Feature worktree (made by `/implement <fid>`) gets none: its session stays in the home folder.

---

## Lifecycle: Auto-Detect Merged Branches at Session Start

After the standard `git fetch --prune` at session start (the script reads what that fetch left):

1. A worktree is finished when **its PR is merged**. A missing branch on `origin` says nothing: a Feature's
   branch is pushed only when its PR is opened, so every Feature being built is missing there.
2. Run the list, from any folder:
   ```
   node "<skill-dir>/bin/merged-worktrees.js" --home "<home>"
   ```
   `<skill-dir>` is the /implement skill folder, `.claude/skills/implement` in an installed project. It changes
   nothing and prints one line per worktree: `offer: <path> on <branch>: PR #<n> merged` or `left: <path>: <why>`.
   It asks the code platform (`get-merged-pr.sh`) for the merged PR. A `<repo>-f<fid>-<suffix>` scratch copy
   follows its Feature's branch.
3. **A Feature being built right now is left.** For a worktree named `<repo>-f<fid>` on a branch
   `feature/<fid>-…` (and its scratch copy) the script runs `feature-state.js live`; when that says `live`
   (activity within 30 minutes) the line reads `Feature in progress`, even with a merged PR. It is never
   offered for removal while it is live.
4. Ask only for an `offer:` line, naming the merged PR:
   > "Worktree `<path>` is on branch `<name>`, whose PR #<n> is merged. Remove it? [y/n]"

   Name the `left:` ones together in one information line, with their reasons, and ask nothing about them.
   A lookup that failed, commits made after the merged PR, and a branch with no merged PR are all left. So is
   a Feature whose PR was never opened (the line says `unfinished Feature, idle <n>m` and how many commits are
   only on this computer): removing it would lose the only copy of them, so it is never offered. Nor is a Feature with
   stories added or left after its merged PR that have no PR of their own yet.
5. On `y`: run `git worktree remove <path>` then `git branch -d <name>` (not for a scratch copy, which has no
   branch of its own). After a squash merge `-d` can refuse: say so and leave the branch.
6. On `n`: leave it — ask again next session.

**Never use `--force`.** If the worktree has uncommitted changes, git refuses to remove it. Surface that error and let the user decide; do not bypass.

---

## Manual Cleanup

```
git worktree list                    # see all worktrees
git worktree remove <path>           # remove one (errors on uncommitted changes)
git branch -d <branch>               # delete the local branch ref
git worktree prune                   # clean up stale worktree metadata
```

---

## Working in a Worktree

Normal git/build/test commands. Nothing special. Notes:
- The shared `.git` history means commits in any worktree are visible to all others on `git fetch`.
- The same branch can NEVER be checked out in two worktrees. Git enforces this.
- Branches you create in any worktree appear in `git branch` output across all worktrees.

---

## The Feature worktree (`/implement` Feature mode)

`/implement <feature-id>` creates its worktree itself, as part of the run, with no per-task
confirmation: the person approved it when they approved the Feature plan (ADR-0005).

- **Feature worktree:** `<repo>-f<fid>`, branch `feature/<fid>-<slug>`, from main. The home folder
  stays on main. Its gitignored config is copied and its restore commands run from the **Worktree
  setup** section below.
- Every story is built in it, one after another, as one commit each. There is no worktree or branch
  per story.
- **Scratch copies**, detached, with no branch, removed by the run that made them: `<repo>-f<fid>-prove` (Prove
  it) and `<repo>-f<fid>-main` (a red test run on the base branch; `<repo>-<id>-main` in a standalone run).
- State never lives in a worktree: every agent writes to the home folder's `tasks/` (its **state
  folder**, ADR-0004).

It is a sibling of the home folder, never nested in it, and the session-start cleanup above applies to
it like any other worktree. Parallel work is one worktree per Feature, never per story. A second session on the same Feature is refused (`feature-state.js claim`, ADR-0006).

---

## Anti-Patterns — Don't Do These

- **Don't copy build artefacts** (`bin/`, `obj/`, `node_modules/`, `target/`, `dist/`, virtualenvs, etc.) into a fresh worktree. Let build tools regenerate. Faster (global package caches handle the heavy lifting), and catches environment drift.
- **Don't put session memory / working notes inside a worktree.** Keep `tasks/` in the home folder; reference via absolute paths so all worktrees share one source of truth.
- **Don't try to check out the same branch in two worktrees.** Git refuses; respect that.
- **Don't `git worktree remove --force` casually** — it discards uncommitted work silently.
- **Don't leave merged worktrees lying around.** They eat 1–3 GB each. Clean them up at session start.

---

## Project-Specific Setup

This rule is stack-agnostic. The project-specific bits live in **`tasks/lessons.md`** (or `tasks/notes.md` in the solo pack) under a section titled **"Worktree setup"**:

- **Files to copy from the home folder into a new worktree** — anything gitignored that the build needs (e.g., `.env`, `appsettings.Development.json`, `local.settings.json`, `config.local.yml`).
- **Files / folders that are SHARED automatically (don't copy)** — `tasks/`, the `.git` history, OS-level secret stores keyed by an in-tree ID.
- **Restore commands to run after creating a worktree** — the exact build/dependency commands for the stack (npm/pnpm/yarn install, dotnet restore, pip install, poetry install, bundle install, go mod download, etc.).

If that section is missing in `lessons.md` / `notes.md`, ask the user once for the values and write them in. The section is kept fresh by the `story-pr-agent`'s full PR prep, in its Docs freshness check (Step 3.5; `mode: freshness` skips Worktree setup): whenever a change adds or renames a dependency manifest, a required gitignored config file, or a setup/restore step, the agent updates this section before the PR is opened.
