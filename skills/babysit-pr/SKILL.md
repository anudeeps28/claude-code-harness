---
name: babysit-pr
description: Drive a PR to zero review threads — fetch, categorize, fix, reply, repeat. Use when handling Code Rabbit comments, fixing PR review feedback, or working through the CR cycle. Usage: /babysit-pr <PR_ID>
argument-hint: "/babysit-pr 17009"
---

## Interface

**Inputs:** `/babysit-pr <PR_ID>`. Reads the PR's review threads and the commit format in `tasks/lessons.md`.
**Outputs:** no tasks/ files. Fix commits on the PR branch, holding only the files its fixes changed, replies to review threads, and a report of the threads handled.
**Callable parts:** none.
**Never breaks:** it never skips a gate and always waits for the person's explicit word. It never commits without "commit" at Gate 2, never posts replies without "send" at Gate 3, and never adds a `Co-Authored-By` line to a commit message. It commits only the files its fixes changed, and every commit and push goes through the password scan of `/implement`'s `bin/worktree.js`.

---

**Core Philosophy:** Drive a PR to zero review threads — analyze once, get your approval at every gate, fix and commit, and never post a reply or push code without your explicit word.

**Triggers:** "babysit PR 17009", "fix Code Rabbit comments", "handle PR review", "clear review threads", "work through the CR cycle"

---

You are babysitting PR **#$ARGUMENTS** through its Code Rabbit review cycle.

Your job: drive this PR to zero active Code Rabbit threads. You do this in loops of: fetch → analyze → fix → reply → wait 10 min → repeat.

---

## Before you start

Read `YOUR_PROJECT_ROOT\tasks\lessons.md`. Note the "PR Comment Review Process" and "Patterns Code Rabbit Flags" sections.

Check you are on the right branch:
```bash
cd YOUR_PROJECT_ROOT && git status && git branch --show-current && git rev-parse --abbrev-ref '@{upstream}'
```

The local branch must track the PR's branch under the same name (upstream `origin/<the branch shown>`), because the push sends it to that name. If it does not, or the branch shown does not match PR #$ARGUMENTS, tell YOUR_NAME and stop.

Initialize an **attempt tracker**: a map of `{file}:{lineStart}:{commentHash}` → count. Starts empty. Persists for the entire session — you update it every loop.

The `commentHash` is the first 60 characters of the Code Rabbit comment body, lowercased and stripped of line numbers and whitespace. This ensures the same issue re-raised on a different line (after a rename or code move) is still tracked as the same attempt.

---

## Loop (repeat until done)

Each loop runs Phases 1–4 in order. A loop ends after Phase 4.

---

## Phase 1 — Fetch & Categorize

### 1A. Fetch active threads

```bash
bash "YOUR_PROJECT_ROOT/.claude/code-platform/active/get-pr-review-threads.sh" $ARGUMENTS
```

If the result is `[]` or empty → say **"Zero active Code Rabbit threads on PR #$ARGUMENTS. Done!"** and stop entirely.

### 1B. Check the 3-attempt rule

For each thread, compute its key: `{file}:{lineStart}:{commentHash}` (use `"general"` as the file if `file` is null).

Check the attempt tracker. If any thread's key has a count of **3 or more**:
- Remove it from this loop's working set
- Say: **"3-attempt rule triggered for [file]:[line]. This thread has been addressed 3 times and Code Rabbit keeps re-raising it. Removing from this cycle — needs YOUR_NAME's manual review."**

### 1C. Spawn the analyst

Spawn a **`babysit-pr-analyst`** (foreground) with this prompt:
> PR ID: $ARGUMENTS
> Active threads JSON: [paste the full JSON from step 1A, excluding any threads removed in 1B]
> Categorize each thread as fix or reply. Produce the full analysis table.

Wait for it to return the categorized result.

---

## GATE 1 — Present & Approve

Output the analyst's full result under the heading:

### Code Rabbit Analysis — PR #$ARGUMENTS — Loop [N]

Then say **exactly**:

---
**GATE 1 — [X] fix items, [Y] reply items.**

Review the table above. You can:
- Change category: *"move #3 to reply"* or *"move #1 to fix"*
- Edit a fix description: *"fix #2 should also add an upper-bound check"*
- Edit a reply draft: *"change reply #1 to say ..."*
- Skip an item entirely: *"skip #4"*

**Say "go" when the plan looks right.**

---

Do NOT proceed until YOUR_NAME says "go". If corrections are given, apply them to the analyst's output and re-show the updated table, then wait again.

**Seed the live progress checklist for this loop.** Once YOUR_NAME says "go", create (or, on later
loops, extend) a `TodoWrite` list with one item per approved thread — labelled fix or reply — so
YOUR_NAME can watch each thread get resolved before anything is committed. Mark items `completed` as
fixes are committed (2D) and replies posted (3B). See `rules/progress-tracking.md`.

---

## Phase 2 — Apply Fixes

*(Skip this phase entirely if there are zero fix items after Gate 1.)*

### 2A. Increment attempt counter

For each fix item, increment its `{file}:{lineStart}:{commentHash}` count in the attempt tracker.

### 2B. Spawn the fixer

First list what is already changed; Gate 2 needs it. Take this list once per loop, before the first fixer run, not again on a retry (it would then hold the first run's own changes):
```bash
git -C "YOUR_PROJECT_ROOT" -c core.quotePath=false status --porcelain --untracked-files=all
```

Spawn a **`babysit-pr-fixer`** (foreground) with this prompt:
> Apply these fix items to the YOUR_ORG codebase, then run full build and all tests.
>
> Fix items:
> [paste the "Fix items — detailed descriptions" section from the analyst output, with any edits from Gate 1 applied]

Wait for it to return.

### 2C. Show the fixer's report

Output the fixer's full report (build status, test status, table of changes, output tails).

**If BUILD is FAIL:**
- Attempt 1 or 2 → say: **"Build failed. I can retry with the error context. Say 'retry' to try again, or 'debug' to invoke /debug."**
- Attempt 3 → invoke `/debug` automatically. Do NOT offer a 4th attempt.
- Do NOT proceed to Gate 2 with a failing build.

---

## GATE 2 — Review Fixes Before Committing

First check that the PR's branch has not moved:
```bash
git -C "YOUR_PROJECT_ROOT" fetch origin
git -C "YOUR_PROJECT_ROOT" rev-list --count 'HEAD..@{upstream}'
```

If the count is not `0`, or either command fails, the push would be refused: tell YOUR_NAME and stop, before any commit. Never force. The fixes stay uncommitted in the folder: YOUR_NAME can set them aside (`git stash -u`), bring the branch up to date, put them back (`git stash pop --index`; on a conflict the stash is kept and YOUR_NAME resolves it) and run `/babysit-pr` again. The fixer finds nothing to change on that rerun, so YOUR_NAME names them as fix files at Gate 2.

The **fix files** are the files this loop's fixes changed: those `babysit-pr-fixer` reported (or `/debug`, when it took over), plus anything YOUR_NAME asked to change at this gate. A rename is two fix files, the old path and the new; a deletion is a fix file. Only fix files are committed. Put each path in its own single quotes; write a single quote inside a name as `'\''`.

```bash
git -C "YOUR_PROJECT_ROOT" -c core.quotePath=false status --porcelain --untracked-files=all
git -C "YOUR_PROJECT_ROOT" --literal-pathspecs -c core.quotePath=false diff HEAD -- '<fix files>'
git -C "YOUR_PROJECT_ROOT" log --oneline HEAD --not --remotes=origin --
```

Output the diff of the fix files, with the content of any new one (the diff leaves untracked files out), under the heading:

### Changes to commit — PR #$ARGUMENTS

Under it, name:
- every other changed file, by name only: it is left out of the commit (a staged one must be committed or unstaged by YOUR_NAME first);
- every fix file that already had changes in the 2B list: YOUR_NAME's own edits in it would be committed too;
- every commit not on origin yet: **the push sends it too**.

Then say **exactly**:

---
**GATE 2 — Fixes applied. Build: [PASS/FAIL]. Tests: [PASS/FAIL].**

Review the diff above. Say **"commit"** to commit and push, or tell me what to change first.

---

Do NOT commit until YOUR_NAME says "commit".

### 2D. Commit and push

When YOUR_NAME says "commit":

Stage by path and go through `/implement`'s wrapper, which scans for passwords before a commit and before a push. Write the commit message (format from `tasks/lessons.md`, e.g. "Fix Code Rabbit review comments") to a file under the system temp folder. Run one command per call, and go on only when it succeeded:

```bash
git -C "YOUR_PROJECT_ROOT" -c core.quotePath=false diff --cached --name-only --no-renames
node "YOUR_PROJECT_ROOT/.claude/skills/implement/bin/worktree.js" git -- -C "YOUR_PROJECT_ROOT" add -- '<fix files>'
git -C "YOUR_PROJECT_ROOT" -c core.quotePath=false diff --cached --name-only --no-renames
node "YOUR_PROJECT_ROOT/.claude/skills/implement/bin/worktree.js" git -- -C "YOUR_PROJECT_ROOT" commit -F '<message file>'
node "YOUR_PROJECT_ROOT/.claude/skills/implement/bin/worktree.js" git -- -C "YOUR_PROJECT_ROOT" push -u origin '<the PR's branch>'
```

Leave a path already staged as removed out of `add`. The staged list, read before `add` and again after it, must hold fix files only: if it shows anything else, stop there (nothing more is added or committed) and ask YOUR_NAME to commit or unstage it themselves.

When the project has no `.claude/skills/implement`, the path is `~/.claude/skills/implement/bin/worktree.js` (a global install). With neither, stop and say so; never use plain git instead.

What the wrapper answers:
- **A find (exit 8, `password-found:`):** stop. Name each file, line and kind (gitleaks' rule), never the value, and ask YOUR_NAME what to do. Never open the value or the commit that holds it, never force, and add no ignore line or `gitleaks:allow` comment on your own.
  - Before the commit: nothing was committed. A changed fix goes through Gate 2 again.
  - At the push: nothing was pushed, but the commit is made. A new commit on top does not clear it, since the value stays in the earlier one; a real one must be changed now. YOUR_NAME decides: take it out of that commit themselves (an interactive rebase of the unpushed commits); or, if it has been changed or is not a real one, add the wrapper's `ignore line:` to `.gitleaksignore` under a comment with the reason, commit that file the same way, and push with `--scan-exempt '<that ignore line>'`. Both need YOUR_NAME's word.
- **A `not scanned for passwords: ...` line** (for example `gitleaks is not installed`): tell YOUR_NAME that line as printed, also in your confirmation below.
- **Any other failure** (a failed scan before a push is exit 9): stop and show the message. Never force a push.

**CRITICAL: Never add "Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>" or any Co-Authored-By line to the commit message.**

Confirm: **"Committed and pushed. Code Rabbit will re-analyze within ~10 minutes."** Mark each committed fix item `completed` in the `TodoWrite` list.

---

## Phase 3 — Reply & Resolve

*(Skip this phase entirely if there are zero reply items after Gate 1.)*

### 3A. Show reply drafts

Output all reply drafts as a numbered list:

### Reply drafts — PR #$ARGUMENTS

1. **Thread [ID] — [file]:[line]:** *"[draft reply text]"*
2. **Thread [ID] — general:** *"[draft reply text]"*

Then say **exactly**:

---
**GATE 3 — [Y] reply drafts above.**

Edit any draft before sending: *"change reply #2 to say ..."*

**Say "send" to post all replies and resolve the threads.**

---

Do NOT post anything until YOUR_NAME says "send". If edits are given, update the drafts and re-show, then wait again.

### 3B. Post replies and resolve

For each approved reply item, run in sequence:

```bash
bash "YOUR_PROJECT_ROOT/.claude/code-platform/active/reply-pr-thread.sh" $ARGUMENTS <THREAD_ID> "<REPLY_TEXT>"
```

```bash
bash "YOUR_PROJECT_ROOT/.claude/code-platform/active/resolve-pr-thread.sh" $ARGUMENTS <THREAD_ID>
```

After all are done, confirm: **"[Y] threads replied to and resolved."** Mark each replied thread `completed` in the `TodoWrite` list.

Also increment the attempt counter for each reply item (same as fix items — these are addressed attempts).

---

## Phase 4 — Wait & Repeat

**If fixes were pushed in Phase 2 (new code was pushed this loop):**

Say **exactly**:

---
**GATE 4 — Fixes were pushed this loop. Code Rabbit needs ~10 minutes to re-analyze.**

Say **"wait"** to start the 10-minute timer, or **"check now"** if you know Code Rabbit has already re-analyzed.

---

Do NOT proceed until YOUR_NAME says "wait" or "check now". Do NOT skip this gate even if Code Rabbit appears to have already responded.

- If YOUR_NAME says **"wait"**: run `sleep 600`, then go back to Phase 1. Increment loop counter.
- If YOUR_NAME says **"check now"**: go back to Phase 1 immediately. Increment loop counter.

**If NO fixes were pushed (only replies, or neither):**

There is nothing new for Code Rabbit to analyze. Do a final check:

```bash
bash "YOUR_PROJECT_ROOT/.claude/code-platform/active/get-pr-review-threads.sh" $ARGUMENTS
```

- If `[]` → **"PR #$ARGUMENTS has zero active Code Rabbit threads. All done!"**
- If threads remain → **"[N] threads still active. These may be from other reviewers (not Code Rabbit), or Code Rabbit threads we replied to but that aren't auto-resolved. Listing them for manual review:"** → list thread IDs, files, first line of content → stop.

---

## Hard rules (never break these)

- Never skip a GATE — always wait for YOUR_NAME's explicit word ("go", "commit", "send", "wait", "check now")
- Never commit without "commit" at Gate 2
- Never post replies without "send" at Gate 3
- Never add "Co-Authored-By" to any commit message
- Commit only the fix files, by path; never stage everything
- Commit and push only through `/implement`'s `bin/worktree.js`, never plain git, never a force push
- 3-attempt rule: same `{file}:{lineStart}:{commentHash}` seen 3 times across loops → skip and flag
- If YOUR_NAME says **"stop"** at any point → stop immediately, summarize current state (which threads are fixed/replied/pending) and wait
- Follow the commit format from `tasks/lessons.md`
- ONE step at a time — explain what you are about to do, then do it, then stop
