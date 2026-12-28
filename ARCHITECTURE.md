# ARCHITECTURE.md — Feature build in `/implement` ("a Feature is one unit of work")

**Version:** 1.0
**Date:** 2026-10-05
**Author:** Anudeep Sharma
**Status:** Draft. Regulated data is in scope (Prove it reads KBA data) and no compliance owner is named yet; see §6.
**Requirements:** [`grill-summary.md`](grill-summary.md) (14 decisions, 2026-09-30), from [`feature-unit-grill-brief.md`](feature-unit-grill-brief.md)
**Platform:** local only. The harness runs in a Claude Code terminal, or started by the local worker, on the developer's machine. The only outside systems are the trackers and each project's own app. The eight sections are adapted to that: cost means tokens and agent runs, scale means how many Features run side by side, and recovery means resume and crashes.

---

## 1. High-level component diagram

```mermaid
flowchart TB
  human([Developer, in a Claude Code terminal or through the local worker])
  subgraph home["Home folder: stays on main, holds tasks/ (all state)"]
    orch["/implement: Feature orchestrator (main session)"]
    state[("tasks/features/fid/ + tasks/stories/sid/")]
  end
  trk[["Tracker adapters (bash): get-issue, get-issue-children, get-blockers, set-status, create-issue (run by tracker-helper, Haiku; except the Feature's approval move to in-progress, made by feature-state.js approve)"]]
  subgraph fwt["Feature worktree: repo-f123, branch feature/123-slug"]
    iface["story-builder: interface (only when the plan changes an Interface; module-lines.js checked the plan)"]
    tests["story-builder: tests, then the suite-runner shows them red"]
    code["story-builder: code, then the suite-runner shows them green"]
    rev["story-reviewer x2, fix rounds, story-pr-agent docs freshness, one commit: Story: #sid"]
    panel["Feature panel: seven checks (security + /security-review, architect, acceptance, made-false, complexity, dead code, loosened)"]
    prove["Prove it (prover), docs check, merge of origin's base branch, PR gate, gh pr create to main"]
  end
  worker["worker: local process on 127.0.0.1 (worker/), reads tasks/ for the board and Feature detail, starts planning runs and builds; its own code writes only plan.v-n.md and steps.jsonl, and clears old history"]
  app[("Project app, via the Observe section: launch, screenshot, read-only API, read-only DB")]

  human -->|"/implement 123, one plan approval"| orch
  orch <--> trk
  orch <--> state
  worker -.->|"reads; writes plan.v-n.md and steps.jsonl"| state
  worker -.->|"starts claude: /implement fid, /implement --resume fid"| orch
  desktop["desktop app (desktop/, Electron): shows what the worker returns, read-only but for its buttons"]
  human -.->|"watches"| desktop
  desktop -.->|"starts it; GET, and one POST per button press, on 127.0.0.1"| worker
  orch -->|"next story, in plan order"| iface
  iface -.->|"or straight to tests when there is no Interface change"| tests
  tests --> code --> rev
  rev -->|"commit sha"| orch
  orch --> panel --> prove
  prove --> app
  orch -->|"progress lines"| human
```

**Folder layout (all siblings, never nested):**

```
claude-code-harness\         home folder, stays on main, holds tasks\ (all state)
claude-code-harness-f123\    Feature worktree, branch feature/123-slug
```

| Component | Owns | Never does |
|---|---|---|
| **Orchestrator** (main session, home folder, Sonnet) | Reads the Feature and its dependency graph. Creates the Feature worktree. Builds the stories one after another in plan order, one commit per story. Runs the Feature panel, Prove it, the closing check (when the Feature completes a coverage table), the merge from the base branch, the PR gate and the PR. Owns the one human stop (the plan gate: plan, coverage, every open question). Writes `tasks/features/<fid>/` and `tasks/stories/<sid>/` and prints progress lines | Edits story code |
| **Feature worktree** | The Feature branch and every story's code, kept out of the home folder so home stays on main ([git-worktrees.md](rules/git-worktrees.md)) | none |
| **`story-builder`, `suite-runner`, `story-reviewer`, `story-pr-agent`** | The per-story work: the approved Interface edit (job `interface`, when the story's plan changes an Interface), tests then code, the suite run, the two reviews, and the docs freshness call (`story-pr-agent` in `mode: freshness`, every story, before its commit). The plan is checked first with `module-lines.js check`. Each gets a **work folder** (the Feature worktree) and a **state folder** (home `tasks/`) | Stage, commit or push (the orchestrator commits) |
| **`tracker-helper`** (Haiku) | Every tracker read and write, so tickets stay out of the main session | Anything but the tracker adapters |
| **Desktop app** (Electron, `desktop/`, [ADR-0008](docs/adr/0008-desktop-app.md)) | One window that shows every project's Features from the worker's localhost API; starts the worker when none answers, and starts it again when it stops or stops answering; keeps a log of itself and its worker under `<HARNESS_HOME>/logs/` | Hold logic, edit a project, call any other network address, or stop a worker it did not start |
| **Worker** (local process, `worker/`, [ADR-0007](docs/adr/0007-local-worker-first-typescript-module.md), [ADR-0009](docs/adr/0009-worker-starts-and-owns-runs.md)) | Reads every registered project's `tasks/` for the board, live updates and Feature detail on 127.0.0.1, writes `tasks/features/<fid>/plan.v<n>.md` and `steps.jsonl`, deletes old history files of merged Features, keeps the Up next list, and starts, streams and ends Claude Code runs: one that plans a Feature on the person's click once a slot is free, ended at its plan gate, and one that builds an approved Feature once a slot is free and the person has said that each Feature it waits for is finished (or, where nothing of one ever came in, its task is closed), after a fetch and fast-forward of the project's clean base branch. Answers and the approval given in the app are written by the project's own `questions.js` and `feature-state.js approve` | Edit any other file in a project with its own code (its own files are in `<home>`: `token`, `runs.json`, `queue.json`, `finished.json`, `pull-requests.json`, `settings.json`, `projects.json` and its log under `logs/`), listen beyond 127.0.0.1, open an outbound connection itself (the programs it starts do), or read the Claude login |
| **Feature panel** | The whole-branch review on `git diff main...feature/<fid>` | Edits the tree while it reads (Hydra rule: commit first, change nothing during the reviews) |

**How deep agents go:** main → builder, runner or reviewer is 1 layer below the main session, and none of them starts agents of its own.

**One story at a time.** Only the orchestrator writes the Feature branch, so there are no merge races and no merge step per story. Each story ends in one commit with the trailer `Story: #<sid>`, made only when its scoped tests and neighbour tests are green, except tests shown to be broken on the base branch (`red-tests.js`); a small repair of one is a further `fix:` commit.

**Main comes in once, before the PR**, and again before an added or left-over story is built after a merge. `worktree.js catch-up` merges `origin/<base>` into the Feature branch (a merge commit only when something came in, never a rebase), and the checks run again. Every clash git reports is worked out by `story-understand-agent` (job `clash`) and asked; `story-builder` carries out the answer. The PR gate stays closed while the branch is behind.

**A suite only CI can run is finished when CI passes.** The PR may open saying `not run here, CI runs it`, when `ci-checks.js covers` finds the job. The run then follows that check (`ci-checks.js wait`, which reads `code-platform/active/get-pr-checks.sh` once a minute and keeps the Feature's claim fresh): the cards stay in review until it passed and its log shows the tests ran. A red one goes to the fix loop and is pushed to the same branch.

**Overlapping stories.** Stories are built in plan order, so an overlap link (same file or module) needs no special handling: the second story starts from a branch that already has the first one's commit. A story that cannot be finished is stuck (§8).

---

## 2. Service / platform selection rationale

| # | Component | Choice | Why this over alternatives |
|---|---|---|---|
| 1 | Story order | **Stories in sequence**, one after another in plan order, in one Feature worktree ([ADR-0005](docs/adr/0005-stories-in-sequence-on-the-feature-branch.md)) | Token cost: a Feature run with parallel stories spent 70 to 90 agents and a 5-hour usage window in about an hour. One at a time also matches the Software Factory's `work-feature`. Rejected: *a worktree per story*, because the fixed cost per story stays and only the rate changes; *parallel stories in one folder*, because build scratch collides and commits get mixed |
| 2 | Worktree creation | **The orchestrator runs `worktree.js feature`** to make the one Feature worktree from the base branch | Keeps the home folder on main. Rejected: *the agent's built-in `isolation: "worktree"`*, which only starts from the default branch or HEAD (Claude Code docs, worktrees) |
| 3 | Story workers | **Named agents `story-builder`, `suite-runner`, `story-reviewer`** (and `tracker-helper` for the tracker), each with a fixed job and no Agent tool | A named agent is a quality contract ([autonomous-mode.md](rules/autonomous-mode.md)), so a `general-purpose` stand-in isn't allowed. The main session keeps the plan, the judgement and the commits, and never holds the code. Rejected: *a runner per story that starts its own agents*, which is the 70-to-90-agent shape |
| 4 | Paths | **Every agent gets a work folder (the worktree) and a state folder (home `tasks/`)**, replacing the single `YOUR_PROJECT_ROOT` | Fixes the single-root rule the build agents carried ("may NOT access files outside `YOUR_PROJECT_ROOT`") and the mix of anchored and bare `tasks/` paths in [implement/SKILL.md](skills/implement/SKILL.md) and the retired `run-tasks` skill. **This is the riskiest edit in the work**: these agents run on every build, standalone ones included |
| 5 | Story → Feature branch | **One commit per story, trailer `Story: #<sid>`, made only on a green scoped run** (tests shown to be broken on the base branch aside) | The Feature branch only ever holds stories that passed, and resume reads the trailers. Rejected: *squash*, because it loses the per-story history; *a merge per story*, because it needs a branch and a worktree per story |
| 5b | A red test the run did not break, too big for a `fix:` commit | **One story added to the same Feature** (3 points or less, one without asking): a new section appended to the approved plan by `feature-state.js add-story`, built by the same story loop. Bigger ones are asked | The break gets tests, review and its own commit without a second plan approval, and no approved section changes. Rejected: *asking about every one*, which stops the run for an ordinary repair; *registering it and going on*, which walks away from a red test |
| 6 | Verify lock | **The default takes no lock**: one story builds at a time in each working folder, so nothing queues (the per-story lock and the executor waves that held it are gone, F73 #83). Setting `verify-lock: global` in lessons/notes, for stacks whose Features share a port, database or global cache, uses `<state>/.verify.lock`, through `test-lock.js`: the one lock for all sessions, in front of each build, test and E2E command of the builder, suite runner, prover, evaluator, acceptance agent and `/local-test` (never a long-running start command) | Only one story builds at a time, so inside a Feature or a standalone run there is nothing to queue. Under `global`, the lock serialises the test commands of runs built side by side. Rejected: *today's one lock per repo*, which queues every Feature behind every other |
| 7 | State format | **Plain `key: value` markdown files, plus single-line progress lines** | Same format as `executor-state.md` and `phase.md` today. Rejected: *JSON*, which would be inconsistent with every existing state file |
| 8 | Tracker access | **Bash adapters, plus the new `set-status.sh` in all four** (ADO, GitHub, Todoist, local) | Existing pattern, works on every tracker |
| 9 | Built-in `/security-review` | **Run from the security reviewer agent, working inside the Feature worktree** | It reviews "the current branch", and the main session's folder is home, on main. **Proven (F6 spike, 2026-10-06, Claude Code 2.1.289):** a subagent cannot type a slash command, so it runs `claude -p "/security-review"` as its own headless session with the Feature worktree as the current folder; that reviewed the worktree's branch against `origin/HEAD` and reported the vulnerability planted there. It needs `claude` on the PATH and an `origin/HEAD`. When either is missing, the agent runs the same checklist on `git diff main...feature/<fid>` and reports the built-in as unavailable, never quietly skipped |
| 10 | One story loop | **A standalone story is built by the same story loop as a Feature's** (`story-builder`, `suite-runner`, `story-reviewer`); the executor, the waves, the plan-lint hook and `/troubleshoot` are retired (F73 #83) | One way to build a story means one set of rules to keep true; the wave machinery only ever served the standalone path and cost more agents for the same result. A failed e2e gate goes to `/debug` and the prover's `diagnose` job. Rejected: *keeping the executor for standalone runs*, which keeps two builders and two sets of lock and restore rules |
| 11 | Base branch → Feature branch | **One merge of `origin/<base>` just before the PR, every clash asked** (and again before an added or left-over story is built after a merge) | The PR is built and tested against what it will land on. Rejected: *a rebase*, because it rewrites the story commits a resume reads; *resolving clashes unasked*, because that guesses what the other change was for |
| 12 | A suite only another system can run | **The project's CI, when a job on pull requests runs it**: `ci-checks.js covers` checks the CI file, `get-pr-checks.sh` reads the check, and passed needs a test summary in its log | Done means the tests ran. Rejected: *trusting a green check*, because a job can be green having run nothing; *ending at the PR*, which leaves the result for the reviewer to find |

**Cloud platform:** none (local only).

---

## 3. Cost-at-scale estimates

The cost is **tokens and agent runs**, not money. The numbers are **measured from the run report once a Demo has run** (§7): every agent result returns its tokens, tool calls and duration, and the report adds them up per story and per Feature. The old parallel design is the reason for the change: one Feature run spent 70 to 90 agents and a 5-hour usage window in about an hour ([ADR-0005](docs/adr/0005-stories-in-sequence-on-the-feature-branch.md)). Nothing here is a guess to plan around until a Demo's report fills it in.

### Shape of one story

| Part | Agent runs | Model |
|---|---|---|
| Interface: `story-builder` (job `interface`), only when the story changes an Interface | 0 or 1 | Sonnet |
| Tests: `story-builder` (job tests), then `suite-runner` to show them red | 2 | Sonnet |
| Code: `story-builder` (job code), then `suite-runner` to show them green | 2 | Sonnet |
| Review round 1: two `story-reviewer` calls (correctness, rules and quality) | 2 | Sonnet |
| Docs freshness: one `story-pr-agent` call (`mode: freshness`), after a clean review, before the commit | 1 | Sonnet |
| **About 7 agents per story** (8 with an Interface change), plus fix rounds | | |
| Fix rounds: a `story-builder` fix, a re-review and a green run each | 3 per round | Sonnet in rounds 1 to 3; in rounds 4 and 5 only the fix builder and the re-review run on Opus, the green `suite-runner` stays Sonnet |

**Self-check and neighbour tests.** Every builder checks its own diff against the project's `docs/self-check.md` (created by the installer, or by the run's first story when there is none) and reports one entry per line; the reviews still review everything. The green run and the last run before the commit hold the story's scoped tests plus every existing test of every module the story changed, listed by `module-lines.js tests` (the whole unit and integration suites when that cannot be told). Neither adds an agent, except that the last run is made again when files changed after the green run.

### Per Feature

| Part | Models |
|---|---|
| Understand and plan (one plan gate) | Opus |
| The seven-check panel on the whole branch | Opus for security, architecture, acceptance and made-false; Sonnet for complexity, dead code and loosened |
| Prove it (`prover`) | Sonnet; Opus to diagnose a failed criterion |
| The closing coverage audit | Opus |
| Orchestrator and tracker moves | Sonnet and Haiku |

### Burst scenario

| Trigger | Impact | Mitigation |
|---|---|---|
| A story hits the 3-attempt rule, or goes to review rounds 4 and 5 | more agents for that story, and Opus for the late rounds | the 3-attempt rule caps retries; at most 5 review rounds; a stuck story is held, not retried forever |
| A long Feature | the usage window is reached partway | `run-paused reason="usage limit"` and resume (§8); only one story runs at a time, so the rate stays low |

One Feature with one story costs about the same as a standalone item.

---

## 4. Data architecture

### Storage

Everything is in the home folder's `tasks/` (gitignored), reached by absolute path, **never inside a worktree**.

| Location | Writer | What lives here | Retention |
|---|---|---|---|
| `tasks/features/<fid>/feature-state.md` | orchestrator; the worker through `feature-state.js` | run mode, plan approved yes/no, Feature branch and worktree, current phase. Per story: status (`pending` / `running` / `committed` / `stuck` / `held` / `skipped`), base ref, commit sha, attempts, and `tests=<passed>/<total>` from the story's last scoped run. Saved after every step. Resume checks it against the `Story:` commits on the Feature branch, which win if they disagree | kept |
| `tasks/features/<fid>/plan.md` | orchestrator; `bin/feature-state.js add-story` appends an added story's section (for one the person added, its `## Coverage` row too) and changes no approved section; `drop-added` removes both again | story order, Demo, proof and observation per criterion | kept |
| `tasks/features/<fid>/added-<n>.md` | `implement-planner-agent` (the orchestrator puts the item's id in the heading) | the drafted section of a story added to repair a test the run did not break, or for one the person wants (`--add`). `add-story` also adds the story to `stories.json` and as a row of `feature-state.md` with `added=<test>` and `points=<n>` (a wanted one with `waiting=yes` and `points=<n>`) | kept |
| `tasks/features/<fid>/plan.v<n>.md` | worker only (a new numbered copy of `plan.md`, written once after the plan gate was shown, never edited) | the plan as it stood at each version | kept |
| `tasks/features/<fid>/phase.md` | orchestrator | Feature-level marker | kept |
| `tasks/features/<fid>/steps.jsonl` | worker only (appended; ADR-0009) | one record per tool call and message of the runs the worker starts, known key shapes masked, long values cut at 8 KB | until last written more than `historyDays` (90) ago, once the PR is merged and the Feature is idle; so are `evidence/` (as a whole) and `side-chat.jsonl` |
| `tasks/features/<fid>/progress.log` | orchestrator | progress lines, appended (§7) | kept |
| `tasks/features/<fid>/questions.json` | `bin/questions.js` only (and `bin/approve.js`, through it); each change holds `questions.json.lock` | every question asked a person, with its options and the answer given | kept |
| `tasks/features/<fid>/review/status.log` | `bin/panel-status.js` | one status line per Feature panel check | kept |
| `tasks/features/<fid>/red-tests.json` (`tasks/stories/<id>/` in a standalone run) | `bin/red-tests.js` only | each red or too slow test the run judged: its evidence, whether the base branch or this run broke it, and the commit or item that settled it | kept |
| `tasks/features/<fid>/skipped-here.md` (`tasks/stories/<id>/` in a standalone run) | `bin/suite-runs.js` only | per suite, the tests last named as skipped because of the machine, with why; a run with no skip clears them | kept |
| `tasks/features/<fid>/review/*.md`, `prove-it.md`, `pr-body.md`, `decisions-log.md` | orchestrator | panel reports, proof results, PR body, and the one decisions log, each line starting `#<sid>:` | kept |
| `tasks/stories/<sid>/` | orchestrator (`ticket.md`: `tracker-helper`) | `ticket.md`, `questions.json` (a standalone run's questions, written by `bin/questions.js`), `executor-state.md` (+ `feature: <fid>`, the `gate-shown:` and `plan-approved:` header lines, the standalone run's `tests:` header line, the red evidence, the review round, `## Interface files` (the approved Interface edit's paths, never restored) and `## Interface gaps` (each builder's report that its Interface was not enough)), `phase.md`, `.tree-baseline` (every story writes its own at step 1, with `git -C <work folder>`, only when absent), `stuck.diff` when a story is stuck. In a Feature the story's plan is its `## Story #<sid>` section of the Feature `plan.md`, so there is no per-story plan or test-strategy; a standalone run writes `plan.md` and `brief.md` there (the brief holds the story's Goal) | kept |

**One commit per story**, with the trailer `Story: #<sid>`, on the Feature branch. The Feature worktree is the only place story code lives.

**One writer per file** is true per Feature, so nothing inside one Feature needs locking but `questions.json`: only one story runs at a time, and the orchestrator writes every state file, except `ticket.md`, which `tracker-helper` writes, and `plan.v<n>.md` and `steps.jsonl`, which the worker writes ([ADR-0007](docs/adr/0007-local-worker-first-typescript-module.md)). The worker also changes state through the project's own scripts ([ADR-0009](docs/adr/0009-worker-starts-and-owns-runs.md)): an answer at any time (`questions.json`); an approval while no run of the Feature is on (`feature-state.md`, `plan.md`, `decisions-log.md`, `progress.log` and the Feature's card on the tracker); as a planning run or a plan update is queued or starts, the plan gate set back, and as a run starts, a hang count cleared (`feature-state.md`) and a claim taken over (`claim.md`); and, as a planning run ends, an approval made during it taken back (`feature-state.md`), unless another session has claimed the Feature since. Across sessions some things are shared, and each is handled: `lessons.md`/`notes.md` and the sprint file are read just before they are edited and re-read after a failed Edit; the shared `.git` is written through `worktree.js`, which retries a lock file another session holds and never deletes one; the test commands queue on one lock under `verify-lock: global`; and the home folder stays on main (the two plain-git writes that remain, branch creation and the rework checkout of the PR's head branch, are not retried, and each asks first when a Feature session is open; a standalone run asks first when a Feature session is open, and stays on main unless the person picks (B)). Before a build the worker also runs a plain `git fetch` and `git merge --ff-only` in the home folder, only on a clean checkout of the base branch; a failed one is said on the card and tried again later. The builders and reviewers write product code and tests, and report back. A Feature run keeps one decisions log, with each line prefixed by its story ([autonomous-mode.md](rules/autonomous-mode.md)).

**`phase.md`** gets two optional keys, `feature:` and `story:`. The contract already says unknown keys are ignored, so `schemaVersion` stays 1.

### Data flow

```mermaid
flowchart LR
  T[[Tracker]] -->|"Feature, children, blockers, comments, attachments"| O[Orchestrator]
  O -->|"plan + Demo + proofs"| FS[("features/fid/")]
  O -->|"ticket + plan slice + work folder + state folder"| R[Builder and reviewers]
  R -->|"code and tests, report"| O
  O --> SS[("stories/sid/")]
  O -->|"one commit per story, Story: #sid"| FB[(feature branch)]
  FB -->|"git diff main...feature"| P[Feature panel + Prove it]
  P -. "shape of evidence only, no PHI" .-> FS
  O -->|"set-status"| T
  FS -->|"pr-body"| PR[(PR to main)]
```

### Regulated data paths

Prove it reads the real system through the read-only APIs and database, which on KBA projects can hold **PHI and PII**.

1. **The Observe section declares an environment**, local or test only. Prod is refused unless the project's rules explicitly allow it.
2. **Prove it records the shape of evidence only**: row counts, ids, field names, status codes, pass/fail. Never raw row contents or response bodies.
3. **Screenshots stay local** in `tasks/features/<fid>/review/`. The PR says what was seen and where the screenshot is, and never attaches it.
4. The security reviewer's "no sensitive data in logs" check covers `progress.log`, `prove-it.md` and `pr-body.md`, and `bin/pr-gate.js` refuses a PR while either of the last two holds a raw value (it names the line and the kind, never the value).

### Partitioning

Not applicable. There are no databases; state is per Feature and per story folder.

---

## 5. Scalability model

### More work at once

**Stories never overlap: parallel only across Features** (story #73). Inside a Feature there is one story in flight, so there is no width setting and no agent limit to manage. Building two Features side by side is built (story #82, [ADR-0006](docs/adr/0006-one-session-per-feature.md)): one session per Feature, each opened in the home folder and building in its own Feature worktree. A second session on the same Feature is refused by the claim (`feature-state.js claim`); under `verify-lock: global` the test commands queue on `test-lock.js`; the disk check counts what other Features will still create (`disk-check.js --feature`). A standalone run that starts while a Feature session is open (`feature-state.js live` says a Feature is live: activity within 30 minutes) asks first, before it checks out a branch in the shared home folder (Risk 4). The table below is what to expect, not something measured.

| | One Feature | Two Features side by side |
|---|---|---|
| Agents at once | the story's builder or reviewers, a handful | twice that |
| Disk (a worktree with dependencies, about 1–3 GB) | 1 extra | 2 extra |
| Machine load | fine | builds and tests run side by side: tests can time out from load, not code ([tasks/notes.md](tasks/notes.md)) |
| Usage window | low rate | about twice the rate |

- The Feature panel runs only after every story is committed, so it never overlaps with the stories.

**Bottleneck order:** the usage window, then machine load when Features run side by side.

### Bigger Features

| | 5 stories | 15 stories | 40 stories |
|---|---|---|---|
| Orchestrator context | fine | compacts, recovered from `feature-state.md` | resume becomes the normal path |
| Feature panel diff | fine | large | **too big to review properly** |
| Plan approval | one screen | long | rubber stamp |

**Limit: 8 stories per Feature, each 1, 2 or 3 points (5 only with a written reason).** `/plan-features` splits anything bigger into two Features, each with its own Demo, so a Feature fits in one sprint. `/implement` warns at plan approval but doesn't refuse.

---

## 6. Security architecture

Claude Code behaviour this section relies on (Claude Code docs, sub-agents and hooks):
- **Background agents' permission prompts pop up in the main session**, so an unapproved command stops the whole run.
- **`PreToolUse`/`PostToolUse` hooks run for every agent's tool calls**, so the existing `safety-check.js` protects builders, test runners and reviewers.
- **Agents can't raise their own permissions.**

### What agents are allowed to run

| Layer | Mechanism | Details |
|---|---|---|
| Allowed commands | **A narrow allowlist, set up before the run** | `git worktree add/remove` (the Feature worktree), `git commit` by path (the merge from `origin/<base>` through `worktree.js catch-up` and `catch-up-finish`, and the run's other git writes, through `worktree.js git --`, which runs only `add`, `commit -F`, `restore` and `push -u origin <branch>` (with `--scan-exempt <commit:file:kind:line>` only for a find the person approved), takes only named files and the branch checked out in the folder git runs in (never main, master or a ref), and which the safety hook judges as the git command it runs, so a commit or push still asks; when `gitleaks` is installed it first scans what is being committed, or every commit `origin` does not have, and a find stops it; a failed scan stops a push; branch creation and the rework checkout stay plain git), the build and test commands from lessons/notes, `trackers/active/*.sh`, `gh pr create`, `code-platform/active/get-pr-checks.sh`, `gh pr view` and `gh pr edit` (on Azure Repos `az repos pr show`; there the edit, `az repos pr update`, asks each time, because an allow rule for it would also allow completing (merging) a PR) for reading and updating the open PR (a CI log is other people's text: it goes to a file, never into a command or the PR), the Observe commands. **Never a blanket "allow all Bash"** |
| Startup check | `allowlist-check.js`: the harness's known commands and those in the lessons or notes file compared with the allowlist | what is missing from that list is shown **before** the run starts, so you approve once at the start |
| Always blocked (`safety-check.js`) | Hook on every agent's tool call | force-deleting a branch, hard resets, `git checkout --` and `git clean -f`, recursive deletes, destructive cloud and SQL commands, package publishing, every push to main or master and every force push (no setting lifts these). Any other `git push`, and every `git commit`, asks; the hook does not ask for the merge commit that `catch-up` makes (ADR-0005 says why). A push through `worktree.js git --` refuses force flags and pushes only the branch checked out in its folder, never main, master or a ref |

### Data classification

| Classification | Examples | Where it may go | Access control |
|---|---|---|---|
| Regulated (PHI/PII) | rows and responses read by Prove it on KBA projects | only in the moment; only its shape is recorded (§4) | read-only credential, test environment only |
| Internal | code, plans, reviews, decisions log | `tasks/` (local, gitignored), PR body | developer |
| Secret | credentials | environment variables or the OS secret store only | developer |

### Secret handling

| Secret | Storage | Rule |
|---|---|---|
| Tracker (`az login`, `gh auth`, Todoist token) | the tool's own login | existing `auth-check.sh`; expired means stop at startup |
| Read-only API / DB for Observe | environment variables or the OS secret store | the Observe section names the variable, never the value. "Read-only" is enforced by the credential (a read-only database user), never just by an instruction to the agent |
| Any credential | never in `tasks/` files, `progress.log`, the PR body or an agent prompt | the security reviewer checks those files |
| One in a commit | never pushed by a run that has `gitleaks` | the scan in `worktree.js` prints commit, file, line and kind, never the value; it finds only the kinds `gitleaks` knows, so a clean scan is not proof (it does not read a UTF-16 file; with git older than 2.36 it does not see what resolving a merge changed, and the push says so) |
| One in a commit message or the PR body | scanned too | a find in the message stops the commit, one in a Feature's `pr-body.md` closes the PR gate |
| A branch that switches its own scan off | the push stops | what only the branch's own `gitleaks:allow` comment, `.gitleaksignore` line or `.gitleaks.toml` hides from the settings of `origin`'s default branch is a find; `push ... --scan-exempt <commit:file:kind:line>` passes one find the person approved |

**Compliance Owner sign-off** (required, because Prove it touches PHI/PII on KBA projects). There is no `tasks/compliance-owners.md` in this project (solo pack); create one from `templates/tasks/compliance-owners.md`. This document stays **Draft** until both are signed:
- Privacy Officer: (unassigned) Date: (pending)
- Security Lead: (unassigned) Date: (pending)

---

## 7. Observability plan

### Progress lines

A fixed single line, printed in the terminal and appended to `tasks/features/<fid>/progress.log`:

```
[harness] ts=2026-10-05T14:02:11Z feature=123 story=201 event=story-started phase=coding
```

| Event | When |
|---|---|
| `run-started` / `run-paused` / `run-finished` | start, any stop, end |
| `phase` | every Feature-level phase change: planning, coding, reviewing, proving, shipping |
| `story-started` / `story-committed` / `story-stuck` | each story's lifecycle |
| `step` | a story step finished; in a Feature `feature-state.js set` writes it when the saved `step=` changes. The worker's Pause waits for it (or `phase`, `review-done`, `story-committed`) |
| `interface-written` | the approved Interface edit is written (job `interface`), before the story's tests |
| `story-added` | the person added a story to an approved plan (written by `bin/feature-state.js add-story`) |
| `review-done` | each panel reviewer, with its finding count |
| `suite-run` | each whole-suite run, with its duration and result (written only by `bin/suite-runs.js`) |
| `proof` | each criterion: met / not met / needs-person |
| `branch-pushed` | the run's one push before each of its PRs, with what the password scan said (a fix after a red CI run, or a story added then, pushes to the open PR again) |
| `pr-opened` | with the PR number |
| `ci-waiting` / `ci-result` | a suite left to CI: waiting for its check, and each answer (`passed`, `failed`, `ran nothing`, `tests skipped`, `missing`); `run-finished` comes only after CI passed, or the person's `open-pr` |

The same safety rules as `phase.md` `detail` ([phase-markers.md](rules/phase-markers.md)): one line, no control characters, a 200-character limit, no PHI or secrets.

### Markers and hang detection

- `phase.md` per Feature and per story, overwritten each step, shows the current state.
- **Hung story:** agents run in the foreground, so a live session cannot see one that has hung (the call never returns), and checking between calls would only misfire on slow agents. A hang ends with the person stopping the session; it is caught on `--resume`, by running `feature-state.js hung` on the running story's `phase.md`. Not updated in **30 minutes** (the existing freshness rule) means one relaunch of that step; the same step stopping a second time (a new step starts the count again) means the run pauses and asks you whether to retry it or mark the story stuck. It never marks a story stuck by itself: on a resume nothing is running, so an old `phase.md` only says the session stopped (a crash, a closed laptop, the usage limit).

### Run report

Written at the end and included in the PR:
- per story: time taken, attempts, findings;
- each suite's latest result (`## Tests`), a suite that did not run with its reason, and each test skipped because of the machine;
- **measured agent count and tokens**. Every agent result already returns its tokens, tool calls and duration, so the orchestrator adds up the totals of every builder, runner, reviewer and panel agent it started. This fills in §3;
- your own answers at the plan gate ("Your answers at the plan gate") and during the run ("Your answers during the run"), the decisions made on your behalf (neither kind of your answers is among them), and anything that needs a person.

### A suite that cannot run

The run first tries to get it running, then asks. A PR opens with a suite that did not run only on the person's explicit `open-pr` answer: `bin/pr-gate.js` stays closed without it, without the `<suite>: did not run: <reason>` line in the PR body, when a line about that suite says pass, when a criterion is marked met although its proof did not run (when the suite named for its kind did not run, or when one of that kind did not run and neither it nor another of the kind passed or failed), and when no suite run is recorded at all. A standalone run has no PR gate and follows the same steps in the skill.

When only another system can run it and the project's CI does, the PR opens saying `<suite>: not run here, CI runs it: <check name>` and the work is not finished until that CI run passes (or, when it ran nothing there, the person answers `open-pr`). The gate wants the matching `ci-owed:` line in the state file and a job on pull requests into the base branch that runs the suite; a criterion only it proves is `waits-for-ci`.

### Alerts

There's no dashboard. An alert is the run stopping and saying why: a stuck or hung story, three failed attempts, a missing tool or permission at startup, the usage limit, a red suite that will not go green, a clash with the base branch, a password find, a suite that cannot run, or CI that did not answer in time.

### Tracing

Not applicable beyond the progress lines. Each line carries `feature=` and `story=`, which is enough to follow one story through a run.

---

## 8. Disaster recovery

| Metric | Target | Current | Gap |
|---|---|---|---|
| **Point lost (RPO)** | at most the step in flight; state saved after every step | met (F1): a step record after every step, re-read first after a compaction | none |
| **Time to recover (RTO)** | minutes: `/implement --resume <fid>`, committed stories never redone | met (F1, F4, F72): `--resume` for a story and for a Feature; `/run-tasks` retired (F7) | none |

### Failure scenarios and recovery

| Scenario | Detection | Recovery | Tested? |
|---|---|---|---|
| Main session compacts | the conversation starts with a summary | re-read `feature-state.md` before anything else, print the current phase again, carry on | yes: `feature-mode.probe.test.js`, and lived through in every Feature's build |
| Terminal closed, laptop asleep, session crash (background agents stop with it) | the developer runs `/implement --resume <fid>` | a resume: the `Story:` commits on the Feature branch are read first, and a story with its commit is skipped. The story in flight carries on from its saved `executor-state.md` step (tests, code, review round). With the PR open and CI still owing, owed repairs and any story handed out are done first, then the panel, Prove it and the PR step still ahead (by the saved phase), then CI is followed again; the run finishes only with nothing owed | yes: `feature-state.test.js` (resume) |
| A builder or reviewer crashes or hangs | an error result, or a hang (no progress for 30 minutes) caught on `--resume`, after the person stopped the session mid-step | the story's uncommitted edits are kept; one relaunch of that step from the saved step; the same step stopping a second time means the run asks you (retry, or mark it stuck) | yes: `feature-state.test.js` (hung, stuck) |
| A story cannot go green or clean | the 3-attempt rule, or round 5 of review is still open | `/debug`, then stop and ask; the story is stuck and nothing is committed for it | yes: `feature-state.test.js` (stuck) |
| Usage limit reached | agents return limit errors | `run-paused reason="usage limit"`, resume once the limit resets | no |
| Tracker unreachable | an adapter error | at startup: stop. During the run: log it and carry on | partly: a failed status write is a `tracker-error` line (F2) |
| Not enough disk | startup check: free space vs. the Feature worktree's estimated size | stop at startup with the number needed | yes: `disk-check.test.js` |
| The base branch moved, or clashes with the Feature | `catch-up` before the PR; `pr-gate.js` fetches and counts | merge and re-run the checks; a clash is asked and the run pauses; behind a third time, it asks. A merge left open by a crash is undone and started again | yes: `catch-up.test.js`, `pr-gate.test.js` |
| A red test the run did not cause | the same test fails on a scratch copy of the base branch (`red-tests.js`) | a small repair in its own `fix:` commit; one story of 3 points or less added to the Feature; a bigger one is asked; `pr-gate.js` stays closed while one is neither, or an added story is not in the PR body | yes: `red-tests.test.js`, `pr-gate.test.js`, `added-story.test.js` |
| Branch moves in the Feature worktree | branch check before every story | stop; never decided automatically | yes: `worktree.test.js` (check-branch) |

**Stuck-story rule (from the grill, Q11):** a stuck story and its dependents are held at `needs-person`. Stories that do not depend on it are still built, in plan order. The run pauses before the Feature-level phases, and there is no PR while a story is stuck.

The two probes that remain (resume after compaction, resume after a crash) were built in F4; the table
above names where each lives. The other two this section once asked for, a merge conflict and a failing
test after a merge, were retired with the per-story merge step ([ADR-0003](docs/adr/0003-orchestrator-only-merger.md)); the one
merge left is the base branch's, above.

---

## Appendix: Decision log

| Decision | Rationale | ADR |
|---|---|---|
| One build skill: `/implement` builds Features; `/story` retired | one build engine; keeps test-first, autonomous, rework and their probes | [ADR-0001](docs/adr/0001-one-build-skill.md) |
| Stories in sequence on the Feature branch, one commit per story (supersedes ADR-0002 and ADR-0003) | token cost (70 to 90 agents in a 5-hour window) and parity with the Software Factory | [ADR-0005](docs/adr/0005-stories-in-sequence-on-the-feature-branch.md) |
| One session per Feature, all opened in the home folder (refines ADR-0004 and the one-terminal rule) | two Features at once, as the factory's `work-feature` runs | [ADR-0006](docs/adr/0006-one-session-per-feature.md) |
| Story worktrees, and merge-tested by the orchestrator (superseded) | parallel stories without shared files; kept for the record | [ADR-0002](docs/adr/0002-story-worktrees.md), [ADR-0003](docs/adr/0003-orchestrator-only-merger.md) |
| Work folder and state folder split for every agent | the only way agents can work in a worktree; changes the prompts every build uses | [ADR-0004](docs/adr/0004-work-folder-state-folder.md) |
| The desktop app: an Electron module with no logic, preload or message channel; it starts, restarts and stops only its own worker | a window on the board whose only changes are what its buttons ask the worker to do | [ADR-0008](docs/adr/0008-desktop-app.md) |
| The worker: a local TypeScript process on 127.0.0.1 that writes only `plan.v<n>.md` and `steps.jsonl` in a project | a live board across projects | [ADR-0007](docs/adr/0007-local-worker-first-typescript-module.md) |
| The worker starts and owns Claude Code runs, behind a token on its API | builds started and watched from the app | [ADR-0009](docs/adr/0009-worker-starts-and-owns-runs.md) |
| One writer per state file; one decisions log per Feature, story lines prefixed `#<sid>:` (the `[plan-gate]` and `[pause-<n>]` lines take none) | one story at a time, so no locking and no lost lines | in this document |
| Verify lock per working folder, with a global setting | builds that share a port or cache queue | in this document |
| Soft limit of 8 stories per Feature | reviewer depth is the real limit | in this document |
| Prove it records the shape of evidence only; Observe test environment only | PHI/PII on KBA projects | in this document |
| Allowlist checked before the run instead of auto or bypass-permissions mode | background-agent prompts would stall the run; runs read PHI | in this document |

## Appendix: Known issues found while writing this

- ~~**`safety-check.js` checks the text of every file written, not just commands.**~~ Fixed in #23: the destructive-command rules apply to Bash only, and the installed global copy now matches the repo. A Write is still checked for hardcoded secrets.
- **`drift-check.js` reads Mermaid diagram labels as component names** and reports them as drift against `todo.md`. Harmless, but noisy on every architecture edit.

## Appendix: What building it taught us

Each Feature (F1–F7) was built and then demoed on a throwaway project with real agents. What those
runs showed that the design did not foresee, and what changed because of it:

- **A subagent cannot wait for agents it starts in the background.** A story runner started its
  reviewers with `run_in_background`, ended its turn "waiting", and reported nothing; their results
  went to the main session. Runners started every agent in the foreground, several in one message
  when they should run side by side (F5). The runners are gone (F72); the rule carries over to the main
  session, which waits for each agent it starts.
- **Paths relative to the current folder break inside a worktree.** `observe-check.js`'s default path
  pointed at a `tasks/` only the home folder has; runners passed the state folder's file explicitly (F5).
  The main session does the same.
- **The built-in `/security-review` can review a Feature branch** when run as `claude -p` from the
  Feature worktree (§2 #9, F6). A subagent cannot type a slash command, so this is the only way in.
- **Agent definitions load when a session starts.** An agent added mid-session is "not found" until a
  restart, and a startup check that only looks for the file cannot see that. It only bites while the
  harness itself is being changed; an install is always followed by a new session (F6).
- **Removal must go through git.** The safety hook blocks recursive deletes, so Prove it's scratch
  copy is a detached `git worktree`, removed by `git worktree remove` only once clean — which doubles
  as the check that every broken line was put back (F6).
- **Nothing was lost retiring `/story` and `/run-tasks`** — but three small things had drifted into
  `/story` only (reading `lessons.md`, the default-branch push guard, the no-PII line for the decisions
  log). The inventory caught them; they now apply in both packs (F7,
  [docs/story-retirement-inventory.md](docs/story-retirement-inventory.md)).
- **Parallel stories cost too much** (F72). A Feature run with a runner per story spent 70 to 90 agents
  and a 5-hour usage window in about an hour. Stories are now built one after another on the Feature
  branch, by a handful of named agents with fixed jobs and a model per job
  ([ADR-0005](docs/adr/0005-stories-in-sequence-on-the-feature-branch.md)).
