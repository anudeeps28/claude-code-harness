# claude-code-harness

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-3.0.0-green.svg)](CHANGELOG.md)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org)
[![CI](https://github.com/anudeeps28/claude-code-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/anudeeps28/claude-code-harness/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/badge/coverage-84%25-brightgreen.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-1372%20passing-success.svg)](hooks/__tests__)

**Claude Code writes the code. This harness manages everything else — stories, plans, reviews, and the paper trail your team needs to trust it.**

33 skills, 23 agents, 12 cross-platform Node hook scripts, 15 rule files (5 path-scoped), tracker integration (ADO + GitHub + Todoist + Local). Install once, ship faster.

See [CHANGELOG.md](CHANGELOG.md) for what's in v2.0.0.

```mermaid
flowchart TB
    subgraph F["/implement &lt;feature-id&gt; — a whole Feature, one PR"]
        direction LR
        F1["Read the Feature<br/>stories, links, Demo"] --> F2{{"Plan gate — plan, coverage,<br/>every question at once"}}
        F2 --> F3["One story at a time, in order<br/>tests · red · code · green · 2 reviews"]
        F3 --> F4["One commit per story<br/>on the Feature branch"]
        F4 --> F5["Feature panel<br/>seven checks on the whole branch"]
        F5 --> F6["Prove it + closing check<br/>real system · every doc line"]
        F6 --> F7{{"PR gate<br/>every criterion met"}}
        F7 --> F8(["One PR"])
    end

    subgraph S["/implement #42 --standalone — one story, bug or description"]
        direction LR
        S1["Understand · goal · plan<br/>source lines, questions"] --> S2{{"Plan gate — plan, coverage,<br/>every question at once"}}
        S2 --> S3["Build the story<br/>tests · red · code · green · 2 reviews"]
        S3 --> S4["Local tests"]
        S4 --> S5["4 reviewers<br/>+ e2e gate"]
        S5 --> S7(["PR"])
    end

    F ~~~ S

    classDef stop fill:#fde2e1,stroke:#c0392b,color:#7b241c
    classDef gate fill:#fdf2d0,stroke:#b7950b,color:#7d6608
    class F2,S2 stop
    class F7 gate
```

The red box is the one place you decide: the plan gate shows the plan, how every requirement line of
the source document is covered, and every question the run has, each with a recommended answer. After
your answers to the questions (or your word to take every recommended answer) and your go, it runs straight to the PR, stopping only for something genuinely new (a contradiction, an
irreversible action, a scope change, a clash with main, a failure it cannot fix; the full list is under
**Autonomous mode**). The amber PR gate is automatic — no PR
while a criterion is unmet. Every step is saved, so `/implement --resume <id>` carries on after a crash.

---

## Why this exists

AI coding tools are powerful — but unstructured. You start a task, the model edits 12 files, and you're not sure what happened or why. There's no plan to review, no evaluation to catch mistakes, and no way to know if the change actually matches what was asked for.

**This harness adds the structure.** Every feature is understood and planned first, and nothing is built until you approve the plan — at one gate where the run asks all its questions at once. Then it builds, checks and opens the PR, and never quietly narrows what you asked for. Not an autonomous agent. A supervised one. (`--autonomous` lets a plan with nothing to ask (an interface change always counts) approve itself — see [Autonomous mode](#autonomous-mode---autonomous) below; `--step` brings back a stop at every phase.)

**If you're on a team**, it goes further. Context switching costs you 20 minutes every session re-reading the story, the architecture doc, and the last PR. Code review bots leave 15 threads and you fix them one at a time, push, wait, repeat. Sprint status lives in your head. And management doesn't trust AI-generated code because nobody can prove a human approved the plan before code was written. The harness handles all of that — tracker integration, PR review loops, sprint files, and the audit trail your team needs.

---

## What it does

### Build — one skill, both packs

`/implement` is the one build skill (ADR-0001). What it builds depends on what you hand it:

```
/implement 40                     ← a Feature: one plan for all its stories, built one after another on
                                    the Feature branch, one review panel and Prove it on the whole
                                    Feature, then one PR
/implement 42 --standalone        ← a single story or bug with no parent Feature
```

**Building a Feature.** `/plan-features` breaks the work into a Feature with stories and the links
between them. `/implement 40` shows you one plan — the stories in dependency order, the Feature's
Demo, and anything it needs from you — and that is the only stop. Then it builds the stories one
after another, committing each to the Feature branch only after its tests pass, runs the seven-check
panel and **Prove it** on the whole branch, and opens one PR — only when every acceptance criterion
is met (a test suite that only your CI can run is named in the PR, and the run is not done until that
check passed and its log shows the tests ran). A red test the Feature did not break is repaired too: a small one in its own commit, one of 3
points or less as one more story of the Feature (listed in the PR), and anything bigger after asking you.

**Building a standalone item.** `/implement 42 --standalone` builds one story or bug on its own
branch: understand → goal → plan → **plan gate** → build the story (the same loop a Feature's story
uses: the approved Interface edit when the plan changes one, tests, red, code, green, two reviews, a docs check of the map and the Interface blocks, a commit) → local tests → four reviewers →
e2e gate → PR, with one stop for you at the plan gate (a stop at every step with `--step`). A story that belongs to a Feature makes
`/implement` ask whether you meant the Feature.

### Solo developers
```
/implement #42 --standalone       ← reads the issue, plans, builds, evaluates, PRs
/implement "add dark mode"        ← no issue needed, just a description
/implement #42 --discuss          ← 3 clarifying questions before planning
/implement #42 --research         ← scan codebase for reusable utilities first
/implement #42 --full             ← --discuss + --research (max understanding)
/implement #42 --step             ← stop after the brief, the goal, green and before the push, the old way
/implement #42 --full --quick     ← max understanding, skip post-build evaluation
/implement #42 --autonomous       ← unattended: a plan with nothing to ask (an interface change always counts) approves itself
/implement --rework 58 "also rename the flag"   ← re-enter a rejected PR, fix on the same branch, push
/implement --resume 42            ← carry on a stopped run (a story or a whole Feature)
/plan                             ← prioritize your open issues
```

**`/implement` flags** (composable):
- `--discuss` — pre-plan Q&A (intent, acceptance bar, constraints, free-form notes)
- `--research` — codebase scan produces a reuse inventory before the plan
- `--quick` — skip Phase 3 (evaluation + acceptance testing)
- `--step` — the old step-by-step run: a stop after the brief, the goal, the tests green and before the push, as well as at the plan gate
- `--auto` — kept for old commands; the build no longer pauses, so it only matters with `--step` (drops the green stop)
- `--full` — sugar for `--discuss --research`; orthogonal to `--quick`
- `--autonomous` — fully unattended: the plan gate approves itself when it has nothing to ask; an interface change is always something to ask, so with any question (a scope reading or an interface change above all) it stops like any run. NOT `--quick`.
- `--rework <PR#>` — mode selector (not additive): re-enter an already-open, rejected PR, merge its review comments with optional typed feedback, fix on the same branch, and push so the PR updates. Its own explicit autonomous entry point.
- `--resume <id>` — carry on a stopped run from its saved step (and review round); a committed story is never redone.
- `--add '<what you want>'` — with a Feature id: put a story into a Feature whose plan is approved, also after its PR was merged. You approve it at a plan gate like any other, and merged stories are never built again. Stories added or left after the PR was merged go out in a new PR from the same branch.
- `--standalone` — build a story or bug that has no parent Feature.
- `--tdd` — kept for old commands; every story is test first (tests, red, then code), so it changes nothing.
- `--no-ship` — run everything up to the PR, then stop before any git step.

### Enterprise teams
```
/implement 9950             ← the same build; also keeps the sprint file's Master Status Table in step
/implement 9950 --autonomous ← a plan with nothing to ask (an interface change always counts) approves itself
/sprint-plan 8              ← reads tracker, creates sprint file, surfaces gaps
/babysit-pr 163             ← loops PR reviews until zero threads remain
```

### Both get
```
/evaluate                   ← adversarial quality check before PR
/debug                      ← root cause diagnosis after 3 failed attempts
/local-test                 ← stack-agnostic build + test runner at 3 levels
```

---

## SDLC lifecycle at a glance

The harness covers the full software development lifecycle. Both solo and enterprise workflows share the same five phases — the difference is which skills you reach for in each one.

```mermaid
flowchart LR
    P0["Decide<br/>/grill-me · /wayfinder · /grill-with-docs<br/>/decision-brief"]
    P1["Define<br/>/research · /prototype<br/>/prd · /prd-critique<br/>/architect · /architect-critique<br/>/design-artifacts · /plan-features<br/>/sprint-plan ◆"]
    P2["Build<br/>/implement<br/>/evaluate · /debug"]
    P3["Ship<br/>/babysit-pr ◆<br/>/local-test · /deploy"]
    P4["Learn<br/>/improve-harness · /zoom-out<br/>/triage · /improve-codebase-architecture"]

    P0 --> P1 --> P2 --> P3 --> P4
    P4 -.->|"next cycle"| P1
```

> ● = solo only &nbsp;&nbsp; ◆ = enterprise only &nbsp;&nbsp; unmarked = both

> **`/plan` ● is not a linear stage.** It reads your *existing* tracker backlog and prioritizes it — so it runs *after* `/plan-features` has created tasks, never before. Think of it as the recurring "what's next?" step at the top of each cycle, feeding straight into `/implement`.

> **Charting a big effort (`/wayfinder`) — grill-me on steroids.** When a direction is too big to settle in one `/grill-me` sitting — many open decisions, not one — start with **`/wayfinder`**. It charts a **map** on your tracker (one map item + child **decision tickets**: research / prototype / grilling / task) and resolves **one ticket per session** until every decision is made, ending in a **spec** (the destination artifact). It *plans, it never builds*. From there rejoin the normal flow: **`/architect`** formalizes the spec → **`/plan-features`** creates the build tasks → **`/implement`** builds them. (Already sitting on a backlog? **`/plan`** prioritizes your existing issues and picks the next one to **`/implement`** — it reads tasks that already exist, so it comes *after* decomposition, never before.)

#### Solo developer path

```mermaid
flowchart LR
    D["Decide<br/>/grill-me<br/>/wayfinder"]
    Def["Define<br/>/prd · /architect<br/>/research"]
    B["Build<br/>/implement #42<br/>/evaluate · /debug"]
    S["Ship<br/>/local-test"]
    L["Learn<br/>/zoom-out<br/>/improve-harness"]

    D --> Def --> B --> S --> L
    L -.->|"new idea"| D
    L -.->|"next from backlog · /plan"| B
```

#### Enterprise team path

```mermaid
flowchart LR
    D["Decide<br/>/grill-me · /wayfinder<br/>/decision-brief"]
    Def["Define<br/>/sprint-plan<br/>/prd · /architect"]
    B["Build<br/>/implement 9950<br/>/evaluate · /debug"]
    S["Ship<br/>/babysit-pr<br/>/deploy"]
    L["Learn<br/>/zoom-out<br/>/improve-harness"]

    D --> Def --> B --> S --> L
    L -.->|"next sprint"| Def
```

### When to use what

| I want to... | Use this |
|---|---|
| Stress-test an idea, plan, or design | `/grill-me` |
| Explain something to a human one piece at a time, checking as you go | `/explain-in-parts` |
| Stress-test a plan against your domain glossary and ADRs | `/grill-with-docs` |
| Chart a big, fuzzy effort — too many decisions to settle in one `/grill-me` | `/wayfinder` |
| Kill a bad feature before spending a sprint | `/decision-brief` |
| Cache research on an external API or integration | `/research` |
| Test a UI or architecture approach before committing | `/prototype` |
| Write a PRD | `/prd` |
| Critique a PRD for gaps, bad metrics, missing rollback | `/prd-critique` |
| Design the system architecture | `/architect` |
| Critique an architecture doc for gaps and risks | `/architect-critique` |
| Generate the full spec stack (DB schema, API ref, diagrams) | `/design-artifacts` |
| Turn any plan (a brainstorm, a PRD, a grill summary) into Features and stories on the board | `/plan-features` |
| Check a design doc or PRD against the merged code, line by line | `/coverage-audit` |
| Build a feature test-first with strict RED-GREEN-REFACTOR | `/tdd` |
| Build a whole Feature, every story, to one PR | `/implement <feature-id>` |
| Build one story, bug or issue | `/implement #42 --standalone` |
| Build a whole story or issue (always test-first) | `/implement #42 --standalone` |
| Carry on a run that stopped part-way | `/implement --resume <id>` |
| Add a story to a Feature | `/implement <feature-id> --add 'export the invoices as PDF'` |
| Get a queue of small fixes shipped before a demo | `/hackathon` |
| Adversarially evaluate code before opening a PR | `/evaluate` |
| Debug a hard or recurring bug | `/debug` (or `/diagnose`) |
| Drive a PR to zero review threads | `/babysit-pr` |
| Deploy and verify (branch-test or post-merge) | `/deploy` |
| Run build + tests at 3 levels | `/local-test` |
| Plan a sprint from the tracker | `/sprint-plan` |
| Ask about sprint status, blockers, or todos | `/pa` |
| Get a high-level map of unfamiliar code | `/zoom-out` |
| Find shallow modules and propose deepening refactors | `/improve-codebase-architecture` |
| Route and categorize an incoming issue | `/triage` |
| Run a weekly self-improvement loop on the harness | `/improve-harness` |

---

## Where does your task list live?

The harness supports three **modes** for tracking work. You pick one at install time.

| Mode | Where tasks live | Local task files |
|---|---|---|
| **Local** | Markdown files in the repo (`tasks/issues/`) | They ARE the tracker |
| **Tracker** | External tracker (GitHub Issues, ADO, Todoist) | None — only story folders |
| **Both** | External tracker (canonical) + a local `todo.md` mirror | Auto-generated mirror only |

**The philosophy:** local task files are shared memory between you and the agent on this machine — per-developer, gitignored, never committed to git. They are not team documents. In **both** mode, the tracker is the boss; `todo.md` is a regenerable printout of it.

This is separate from the **execution workspace** (`tasks/stories/<id>/`), which always exists in every mode. Story folders hold the brief, plan, saved state, and review files that agents pass between phases — they are working memory for the current story, not the task registry.

### Local mode basics

- **One file per task** in `tasks/issues/` — e.g. `tasks/issues/42.md`
- **Sequential integer IDs** — IDs are bare numbers (`42`), never reused. The next ID is the highest existing + 1.
- **Hand-editing a task's body is fine** — the body (below the YAML frontmatter) is where task-specific notes live
- **`todo.md` is the self-updating dashboard** — auto-generated, never edit it by hand. It regenerates whenever tasks change.
- **`notes.md` is your scratchpad** — session narrative, ad-hoc notes, and conventions go here
- **PRs reference tasks** with `Task: 42` trailer lines (the story-pr-agent writes them for you). In tracker/both modes, native closing keywords (`Closes #N`, `Fixes AB#N`) are used instead.

---

## Quick start

```bash
git clone https://github.com/anudeeps28/claude-code-harness
node claude-code-harness/install/install.js        # Windows, macOS, Linux
# or, on Unix if you prefer Bash:
bash claude-code-harness/install/install.sh
```

**The clone you just made is disposable** — the installer copies the harness into your project's
`.claude/` and records how to fetch updates later. You can delete `claude-code-harness/` afterward;
`/update-harness` re-fetches the source on demand (no persistent clone is kept anywhere). See
[Updating the harness](#updating-the-harness).

The installer asks:
1. **Global or project?** — `~/.claude/` (all projects) or `.claude/` (one repo)
2. **Solo or Enterprise?** — Simpler issues workflow or full sprint ceremony
3. **Where should your task list live?** — Local files (`tasks/issues/`, no accounts needed), an external tracker as the single source of truth (GitHub or Todoist on solo; Azure DevOps, GitHub, or Todoist on enterprise), or both (external tracker plus a local `todo.md` mirror the harness keeps in sync)
4. **Where do your pull requests live?** — GitHub / GitHub Enterprise, Azure Repos, or none. Picks the code-platform adapter, independent of the tracker.
5. **Your details** — Name, org, project paths. Fills in all placeholders automatically.
6. **PRD output mode** — File only, tracker only, or both (with canonical source choice)
7. **CONTEXT.md + ADR** (project only) — Copies a CONTEXT.md template (architecture map, domain glossary and codebase conventions) and the ADR convention to your project root.

A project install also writes `docs/self-check.md`, five lines on what code in this project always does. Commit it and add your own lines: every builder checks its change against it. `--update` adds the file when it is missing and never changes it.

Then:
- **Solo:** `/implement #42` or `/plan`
- **Enterprise:** `/implement 9950` or `/sprint-plan 8`

**Non-interactive / scripted installs** — pass answers as flags so `--yes` needs no follow-up edits:

```bash
node claude-code-harness/install/install.js --yes --project /my/app \
  --name "Alex" --project-name "my-app"
```

`--help` lists every flag (`--pack`, `--tracker`, `--prd-mode`, ADO/Todoist/team fields, etc.). Any values you omit stay as placeholders, and the installer names their flags; for Azure DevOps values it also prints the `--update` command that sets them.

---

## Updating the harness

Updates are **fetch-on-demand** — there is no persistent clone to maintain. `/update-harness` reads
the `update` config in your `.harness-manifest.json`, fetches the harness source (a shallow clone to a
temp dir, discarded afterward), applies the changes, and cleans up.

```bash
/update-harness                  # interactive — checks, shows changelog, asks before applying
/update-harness --global         # target only the global install
/update-harness --project        # target only the project install
```

**Update channel** — how "latest" is resolved. Default is the newest `main`; you can pin a version or
point at a local clone:

| Channel | What it does | Set it with |
|---|---|---|
| `latest` *(default)* | Always the newest `main` on GitHub | `--latest` |
| `pinned` | Stays on a version tag until you bump it | `--pin <version>` |
| `local` | Updates from a local clone (harness development / offline) | `--local <path>` |

The channel flags work at **install time** and with **`--update`** to re-point an existing install:

```bash
/update-harness --pin 3.2.0      # pin this install to v3.2.0
/update-harness --latest         # go back to tracking the newest main
```

Headless (no Claude needed) — fetches on demand just like the skill:

```bash
node <harness-checkout>/install/install.js --check  --project /my/app   # read-only version check
node <harness-checkout>/install/install.js --update --project /my/app   # apply updates
# --source <dir> reuses an already-fetched checkout instead of fetching again
```

Updates are safe:
- A **snapshot** is saved to `~/.claude/.harness-backups/` before any mutation (the last 3 of each project are kept)
- **Your own files stay.** A skill, agent, hook, rule or script you added is never changed or removed. A harness file you edited is copied to `~/.claude/.harness-kept/` before the new version replaces it, and the update names it; files the manifest has no fingerprint of (from an older version, also after a tracker switch there) are copied too, with one summary line for all of them. That folder is never cleaned up for you
- An edited **`harness-roles.json`** stays as it is; the new one is written beside it as `harness-roles.new.json`. On the first update from an older version, which kept no fingerprint of it, it is replaced instead: a copy is kept and the summary line names it
- `--update --dry-run` names what it would keep, and writes nothing
- **settings.json** is surgically reconciled — your permissions, env vars, MCP config, and custom hooks keep their values. If you changed one of the harness's own hooks in it, a copy is kept before that hook is set back
- **Orphaned files** (removed from the harness source) are cleaned up automatically, an edited one after a copy is kept
- **Rollback** in one command, which the update prints (on Windows, run it in Git Bash): `cp -R "<snapshot-path>/." "<target>/" && rm "<target>/.harness-snapshot.json"`

Installs created before the `update` block gains it automatically on the first update (the old
`answers.harnessRepoPath` clone pointer is dropped). Installs created before v2.1 also run a one-time
backfill to create `.harness-manifest.json`.

---

## Prerequisites

- [Claude Code](https://claude.ai/code) installed
- `jq` — required for every install ([download](https://jqlang.github.io/jq/download/)); the tracker adapters depend on it
- **For ADO:** `az` CLI + `az extension add --name azure-devops`
- **For GitHub:** `gh` CLI + `gh auth login`
- **For Todoist:** `td` CLI on your `$PATH` (or point `$TODOIST_CLI` at the binary)
- **For local tracker:** no external CLI needed

---

## Skills

Skills are invoked with `/skill-name` in Claude Code. Each skill is a folder under `skills/` with a `SKILL.md` file and optional supporting files (templates, scripts, reference docs).

### Build (both packs)
| Skill | Usage | What it does |
|---|---|---|
| **implement** | `/implement <feature-id>`, `/implement #42 --standalone` or `/implement "add dark mode"` | The one build skill. A Feature: every story one after another on the Feature branch, one review panel, Prove it, one PR (stories added or left after it is merged go out in a new one). A story, bug or description: plan, execute, evaluate, PR. `--resume` carries on a stopped run; every story is built test first. On the enterprise pack it also keeps the sprint file in step |

### Solo workflow
| Skill | Usage | What it does |
|---|---|---|
| **plan** | `/plan` | Read open issues, prioritize, create a simple work plan |

### Enterprise workflow

The one skill the solo pack does **not** install — it drives the sprint and spawns enterprise-only agents.

| Skill | Usage | What it does |
|---|---|---|
| **sprint-plan** | `/sprint-plan <N>` | Sprint planning — reads tracker, writes sprint file, surfaces gaps |

`/story` and `/run-tasks` were retired in favour of `/implement` and `/implement --resume`; an upgrade
removes them. [docs/story-retirement-inventory.md](docs/story-retirement-inventory.md) lists where
each thing they did now lives.

### Shared skills (both packs)
| Skill | Usage | What it does |
|---|---|---|
| **babysit-pr** | `/babysit-pr <PR>` | Drive a PR to zero review threads |
| **evaluate** | `/evaluate` | Adversarial quality check before PR |
| **debug** | `/debug` (alias: `/diagnose`) | Feedback-loop-first diagnosis — builds a deterministic pass/fail signal, then tests ranked falsifiable hypotheses one at a time |
| **deploy** | `/deploy` | Deploy and verify (branch-test or post-merge modes) |
| **local-test** | `/local-test [1\|2\|3\|e2e]` | Build, test, and Docker integration at 3 levels, plus the e2e gate (no e2e command is NOT SET UP, a fail — never a skip) |
| **prd** | `/prd` | Generate a Product Requirements Document |
| **pa** | `/pa <question>` | Personal assistant — answers from task files, keeps them in sync |
| **sync-tasks** | `/sync-tasks` | Report drift across task files and project artifacts (PRD, architecture, ADRs). Auto-suggested when `drift-check` hook hard-blocks |
| **improve-harness** | `/improve-harness [days]` | Self-improvement loop — finds recurring friction in recent sessions/evaluations and proposes harness edits. Never auto-applies |
| **grill-me** | `/grill-me <plan or design>` | Decision-tree interrogation of a plan, design, or proposal — serial questions with recommendations until shared understanding is reached |
| **wayfinder** | `/wayfinder <loose idea>` or `/wayfinder <map ID>` | Plan an effort too big for one session as a map of decision tickets on the tracker — chart once, then resolve one ticket per session until the way is clear. Works on all four trackers |
| **decision-brief** | `/decision-brief` | Pre-PRD assumption pass — 4 inline phases produce a Decision Brief with tiered evidence thresholds and a risk-ranked test plan |
| **prd-critique** | `/prd-critique <path> [--brief <path>]` | Run 6 critique checks on a PRD — metric validity, NFR specificity, failure modes, assumption traceability, rollback plan, intent clarity. Read-only |
| **plan-features** | `/plan-features [<what to plan, or a path>] [--parent "<id>"] [--standalone] [--milestone "<name>"] [--section "<name>"] [--dry-run] [--settings]` | Turn any plan — a rough brainstorm, a PRD, a grill or wayfinder summary, architect output, a feature file — into a parent Feature + vertical-slice stories with real blocked-by edges, after reading the repo's docs, feature files and code. The Feature (or a `--standalone` item) carries a required **Demo** saying what visibly changes and where you see it, and nothing is created when no Demo can be written. At most 8 stories of 1, 2 or 3 points (5 only with a written reason); every item carries a CC/SD change ticket, asked for every run until it has one; stories carry acceptance criteria, technical requirements and QAble. Cycle-checked before anything is written. Creates the items itself after one approval, or writes `plan.md` for the Scrum Master (a per-repo setting). Uses each backend natively: GitHub milestones/projects, ADO work item types and area/iteration paths, Todoist p1–p4 priority, sections, and an uncompletable feature header. Replaced `/to-issues` |
| **grill-with-docs** | `/grill-with-docs <plan or design>` | Like /grill-me but anchored in CONTEXT.md and ADRs — challenges vague terms against the glossary, surfaces plan-vs-decision contradictions, updates CONTEXT.md with resolved terms |
| **research** | `/research <topic> [--urls ...]` | Research an external API, integration, or library — caches provenance-tagged findings in research.md for downstream agents to read |
| **architect** | `/architect <path-to-PRD>` | Design system architecture from a PRD — interactive 8-section ARCHITECTURE.md with Mermaid diagrams, cost model, and compliance gates |
| **architect-critique** | `/architect-critique <path> [--prd <path>]` | Run 5 critique axes on an architecture doc — NFR fit, failure modes, cost stress-test, security posture, operability. Read-only |
| **prototype** | `/prototype <feature or question>` | Throwaway prototyping — creates 1-3 candidate approaches in `_prototype/`, compares trade-offs in decision.md, cleans up losers after user picks |
| **zoom-out** | `/zoom-out [file or module]` | High-level map of unfamiliar code — callers, dependencies, patterns, architecture context. Conversational, no file artifact |
| **improve-codebase-architecture** | `/improve-codebase-architecture [area]` | Find shallow modules, apply the deletion test, propose deepening refactors. Updates CONTEXT.md, proposes ADRs for rejected ideas |
| **triage** | `/triage <issue-id>` | Route incoming issues through a 5-state workflow with bug/enhancement categorization, reproduction attempts, and tracker label management |
| **design-artifacts** | `/design-artifacts [all \| doc-name ...]` | Generate the project-level spec stack from ARCHITECTURE.md + PRD — database schema, API reference, sequence diagrams, data flow, deployment, dev guide, debugging guide |
| **tdd** | `/tdd <feature or behavior>` | Strict RED-GREEN-REFACTOR cycles with vertical slicing — one behavior at a time, test first, no refactoring while RED |
| **hackathon** | `/hackathon [list of changes]` | Demo-deadline mode — work a queue of small changes one at a time, each built, launched, and looked at before the next. Cuts process, never verification |
| **calibrate** | `/calibrate` | Learning effectiveness dashboard — shows how learnings are performing, promotes high-scoring ones to permanent rules, archives ineffective ones |
| **sync-tracker** | `/sync-tracker [--dry-run]` | Reconcile merged PRs and completed work against open tracker items — closes delivered issues/tasks in GitHub, Todoist, or ADO, and runs the closing check when the last item traced to a document closes |
| **coverage-audit** | `/coverage-audit <coverage file or doc> [--ref <folder>] [--now]` | The closing check for work planned from a document — a fresh read-only agent marks every requirement line Built, Partly or Missing against the code (never the plans); gaps become new stories or owner-approved out-of-scope lines |
| **update-harness** | `/update-harness [--global\|--project]` | Check for and apply updates to your claude-code-harness installation — resolves target, shows changelog, applies updates with human confirmation |

---

## How `/implement` works

### A Feature (`/implement <feature-id>`)

```
PLAN THE FEATURE
  → Reads the whole Feature: its stories, the links between them, comments, attachments
  → Orders the stories by dependency; checks the Demo against the Observe section
  → The one stop, the plan gate: the plan, the coverage of the source lines, and "Before I finalize
    this plan I need" (missing material, untestable criteria, decisions that are not ours, missing
    access, contradictions, scope readings), each with a recommended answer

BEFORE THE FIRST STORY
  → Disk check for the Feature worktree; lists the run's known commands no allow rule covers

RUN THE STORIES
  → One story at a time, on the Feature branch, once its blockers are committed
  → Each built by story-builder and checked by story-reviewer, then one commit with a "Story: #<id>" line
  → The builder checks its diff against docs/self-check.md; every existing test of each changed module
    runs before the commit
  → A story that is BLOCKED twice is stuck: it and its dependents wait for a person, no PR

THE FEATURE PANEL
  → Seven checks on main...feature: security (with the built-in /security-review), architecture,
    acceptance, made-false, complexity, dead code, loosened — each on its own model
  → Fixes go to `story-builder` (job fix); only the reviewers whose areas changed run again

PROVE IT, THE PR GATE, ONE PR
  → Each criterion's proof on the real system; any tool the Feature makes run on a second case
  → In a scratch copy, the line that makes each criterion true is broken once: its test must go red
  → Then the base branch is merged in; each clash is a question for you, and the checks run again
  → No PR while a criterion is not met, unless a person needs to sign it off or chose to defer it, or it
    waits for CI
  → One PR from the Feature branch, with the run report and the decisions made on your behalf
```

### A story, bug or description (`/implement #42 --standalone`)

```
Phase 1: UNDERSTAND
  → Spawns story-understand-agent; reads the whole ticket + codebase + project docs
    (on the enterprise pack, the sprint file's notes too)
  → Carries the ticket's source requirement lines (or extracts them from a named doc) and open questions
  → Writes handoff contract: tasks/stories/<id>/brief.md

Phase 1.5: GOAL DEFINITION
  → Defines the e2e modality, acceptance criteria (each with a proof), concrete gate
  → Every source requirement line becomes a criterion, verbatim

Phase 1c: PLAN
  → Spawns implement-planner-agent with brief + goal as input
  → Writes tasks/stories/<id>/plan.md: the Demo, the probes and one "## Story #<id>" section
    (files, tests to write first, criteria with their proofs, source lines, commands, questions) and
    a Coverage table mapping every source line to a criterion
  → Every story is test first (a bug's first test reproduces the bug); --tdd changes nothing
  → Checks: Demo never weaker, a proof per criterion, probes planned, every source line kept verbatim,
    every source line mapped in the Coverage table (source-lines.js plan-coverage)
  → THE PLAN GATE (the one stop): plan, coverage, every open question with a recommended answer

Phase 2: BUILD THE STORY (the story loop, as in a Feature)
  → story-builder writes the tests, suite-runner shows them red (the red is recorded), story-builder
    writes the code, suite-runner shows them green, two story-reviewers, then the story's commit
  → In your working folder, no isolation; a branch check before the loop and a restore before each retry
  → The builder checks its diff against docs/self-check.md; every existing test of each changed module
    runs before the commit
  → 3 failures → auto-invokes /debug; a failure it cannot fix stops the run

Phase 2.5: LOCAL VERIFICATION
  → Runs /local-test to verify full build + tests pass (stack-agnostic)

Phase 3: REVIEW + e2e GATE + PR
  → Four review agents in parallel: evaluator, acceptance, architect, security
  → The e2e goal gate — evidence-driven re-approach on a failure, never a blind retry
  → Closing check when this story completes a coverage table: every doc line vs the code
  → Review fixes go to story-builder test first and are committed on their own
  → Drafts the PR description (enterprise: updates the Master Status Table)
  → Pushes and opens the PR — no stop (with --step: you push, open the PR and say 'pushed')
```

Every step leaves a saved state behind, so `/implement --resume <id>` carries on from the last
finished step after a crash, a closed terminal or a compaction.

---

### Autonomous mode (`--autonomous`)

**Every run is autonomous after its plan gate.** Understand, goal and plan run back to back and end at
one gate: the plan, the coverage of the source requirement lines, and every open question with a
recommended answer. After your answers and your go, build → local tests → review → fix loop → PR run without stopping.
At each point that would once have been a stop, the run takes the recommended option if the decision
is reversible, and logs one line to `tasks/stories/<id>/decisions-log.md`.

**`--autonomous`** is for fully unattended runs: the plan gate approves itself when it has nothing to
ask (no open question, no unmapped source line, and no `ask:` or `split:` line (an interface change, a new dependency, a promise at risk or a story touching more than three modules is always one)).
An interface change is always something to ask. With any question it stops like any run. It does NOT imply `--quick`: evaluation, acceptance
testing and the e2e goal gate still run.

**Never shrink scope.** Reading a requirement more narrowly than written, doing part of it, or
choosing between two readings is never a "reversible decision": it is asked at the plan gate, or the
run pauses if it only shows up mid-build. In every mode.

**Pause-anyway triggers** — the run stops and asks: a contradiction it can't reconcile, an
irreversible action, a scope change, scope narrowing, a missing dependency, a suite that cannot run, a clash
with the base branch, a password find, a push that fails or a password scan that fails twice, CI that has
not answered at the time limit, a PR closed without merging or merged with only a push still left, a big repair of a
test the run did not break, or the 3-failed-attempts rule (routes to `/debug`). A task that still fails after that, or is BLOCKED, also halts the run.

**The PR is the human gate at the end.** It's opened non-draft, and it carries a "Decisions made on your behalf" section rendering the decisions log minus your own answers (those given at the plan gate appear under "Your answers at the plan gate", those given during the run under "Your answers during the run") — so you see every reversible call made without
you. There is no auto-merge: the PR always waits for your verdict — approve to merge, or request
changes and then re-enter the PR yourself with `/implement --rework <PR#>` (see the reject loop below).

**Two entry doors.** (1) A task already in the tracker → `/implement #42 --autonomous` runs
autonomously end to end. (2) A loose idea → define it interactively
first with `/wayfinder` or `/grill-me` (these stay a conversation, never autonomous), then hand the
resulting task to an autonomous run.

**Reject loop.** `/implement --rework <PR#> ["typed feedback"]` re-enters a rejected PR — it merges
the PR's review comments with any optional typed feedback into one fix list, fixes on the same
branch, and pushes so the PR updates in place.

**DevOS Bridge.** This is the harness half of DevOS's launch-and-watch pipeline; the DevOS Bridge
(separate repo) will later spawn each pipeline role as its own session using this same flag.

---

## Agents

| Agent | Model | Used by | Role |
|---|---|---|---|
| `implement-planner-agent` | opus | `/implement` Phase 1c | Plans the story section(s) from brief + goal — one pass |
| `story-understand-agent` | opus | `/implement` Phase 1 | Reads the whole ticket + docs (and the sprint file on enterprise), produces the brief |
| `story-pr-agent` | sonnet | `/implement` PR step | The PR description and checklist (commits nothing); the Master Status Table on enterprise; and, for every story, the docs freshness of the architecture map and the Interface blocks |
| `evaluator-agent` | opus (Feature panel: sonnet for the complexity and dead-code parts) | `/evaluate`, `/implement` 3 and Feature panel | Adversarial quality check + test coverage, complexity, dead code, and what the change made false (no security/arch overlap) |
| `acceptance-test-agent` | opus | `/implement` 3 and Feature panel | Verifies every criterion (carried-over and Feature-level too) and asks whether each test could pass with it unmet; claims with nothing behind them |
| `architect-reviewer-agent` | opus | `/implement` 3 and Feature panel | Architecture drift, NFR compliance, data-flow integrity, migrations on a database that already exists |
| `security-reviewer-agent` | opus | `/implement` 3 and Feature panel | OWASP Top 10, PHI/PII detection, auth patterns, dependency vulns, who can reach each endpoint once deployed, fixtures as evidence, plus the built-in `/security-review` |
| `coverage-auditor-agent` | opus | `/coverage-audit` | The closing check's reader — every requirement line of a document vs the code, Built / Partly / Missing with file evidence; never reads the plans |
| `loosened-reviewer-agent` | sonnet | `/implement` Feature panel | Every check, skip or baseline the branch relaxed (with reason, owner, re-check), and what will cost money or change operations |
| `prover` | sonnet | `/implement` Prove it | Runs each criterion's proof on the real system in a scratch copy, a tool on a second case, breaks each main test once; one line per criterion; fixes nothing. Job `diagnose` (the cause of a failed criterion, also for a standalone story's e2e gate; it needs only the criterion, its three records and what was seen) is called on opus |
| `story-builder` | sonnet | `/implement` | Writes the approved Interface lines (job `interface`), the tests first from the criteria, the code that turns them green, or a fix; never stages, commits or pushes |
| `story-reviewer` | sonnet | `/implement` | Reviews in one named mode (Correctness, Rules and quality, Re-review, Cross-story); findings only, edits nothing |
| `suite-runner` | sonnet | `/implement` | Runs the build and test commands and returns only exit codes, durations, counts, what did not run, each failing test's first error line and any slow unit test |
| `tracker-helper` | haiku | `/implement` | Runs the given tracker adapter commands (card moves, deferral items), reads each write back and reports it; never improvises another command |
| `babysit-pr-analyst` | sonnet | `/babysit-pr` | Categorizes threads as fix/reply |
| `babysit-pr-fixer` | sonnet | `/babysit-pr` | Applies code fixes |
| `sprint-plan-tracker-reader` | haiku | `/sprint-plan` | Calls tracker CLI |
| `sprint-plan-docs-reader` | haiku | `/sprint-plan` | Reads docs/ folder |
| `sprint-plan-gap-analyzer` | opus | `/sprint-plan` | Produces planning questions |
| `debug-agent` | opus | `/debug` | Root cause diagnosis |
| `chief-operator` | opus | standalone (`--agent`) | Main-session project operator — researches, decides, delegates via handoff files + tracker tasks. Never implements. |
| `build-session` | opus (1M) | role session (`--agent`) | The build session of the two-session pipeline — understand → plan → code → test → fix, then commit/push and open the PR |
| `review-session` | opus (1M) | role session (`--agent`) | The fresh adversarial review session — report-only, BLOCK vs ADVISORY verdict to the story files, never edits code |

**Model routing:** Opus for thinking/judging, Sonnet for writing code, Haiku for simple data gathering.
The two **role identities** (role ids `builder` and `reviewer`, run by the `build-session` and
`review-session` agents) are not sub-agents — they are whole sessions an external orchestrator
spawns, declared in the role roster below. The agent files were renamed from `builder.md` and
`reviewer.md` so the names cannot be mistaken for a generic helper; the role ids, which external
consumers read, did not change.

### Role roster

`.claude/harness-roles.json` (schemaVersion 2) declares the per-work-item pipeline as **two sessions**:

| Role | Runs | Model / effort | Produces |
|---|---|---|---|
| `builder` | `/implement` (both packs) | opus 1M / medium | plan, code + tests, pushed branch, drafted PR body |
| `reviewer` | `/evaluate` | opus 1M / high | evaluation, acceptance, architecture and security reports — never code |

Each role also declares its model's `contextWindow` in tokens (both roles: 1,000,000 for opus 1M).
An orchestrator sizes its context-recycle check off this rather than guessing from the model id, so a
new model's window is a roster edit and never a code change. It is optional and additive — an absent
or invalid value falls back to model-derived sizing — but the shipped roster always declares it, and
`model` and `contextWindow` are only correct together: change one and you must change the other.

Each role also carries a `phases[]` list — **display metadata only** (planning → Navigator, coding →
Shipwright, testing → Lookout, reviewing → Warden, shipping → Harbormaster). Renaming a persona is a
roster data edit, not a code change. The skills announce the current phase by writing
`tasks/stories/<id>/phase.md` at every subagent boundary — see `rules/phase-markers.md`.

The roster is per-project data: a team on a tighter plan edits their own copy to declare smaller
models and windows, with no code change anywhere.

---

## Hooks

All hooks run on Node.js (>= 20). One cross-platform implementation.

| Hook | Event | What it does |
|---|---|---|
| `safety-check.js` | PreToolUse (Bash\|Write) | Blocks destructive git/file/cloud operations + Write of hardcoded secrets |
| `catalog-trigger.js` | PostToolUse (Write/Edit) | Rebuilds SKILLS_CATALOG.md when skills change |
| `drift-check.js` | PostToolUse (Write/Edit) | Detects cross-file drift in task files and project artifacts (PRD, ARCHITECTURE.md, ADRs) — 11 invariants covering enum consistency, cross-references, NFR coverage, ADR contradictions, and more |
| `todo-render-trigger.js` | PostToolUse (Write/Edit), not wired by the installer; add by hand (CONFIGURE.md) | Re-renders `tasks/todo.md` when a file under `tasks/issues/` is edited directly (local tracker mode only) |
| `pre-compact.js` | PreCompact | Saves in-progress state before context compression |
| `tracker-sync.js` | SessionStart + SessionEnd | Tracker sync sweep — on start, flags open items that look delivered; on end, closes items with explicit written evidence (merged PRs with closing keywords). Never auto-acts on ambiguous evidence |
| `session-log.js` | SessionEnd | Appends session metadata to sessions.jsonl |
| `inventory-check.js` | PreToolUse (Bash) | On `git commit`, blocks a new skill or agent with no README row and README counts or `VERSION` and CHANGELOG that disagree with the tree |
| `session-start-msg.js` | SessionStart | Prints a tracker-aware startup message from `.claude/.harness-manifest.json` |
| `session-context.js` | SessionStart | Injects the top learnings as a soft hint |
| `session-router.js` | SessionStart | Detects a new or active project and injects a next-step hint |
| `catalog-skills.js` | spawned by `catalog-trigger.js` | Scans skills, agents and hooks and writes SKILLS_CATALOG.md |

---

## Rules

`rules/` holds 16 `.md` files. 5 are **path-scoped** — they carry `paths:` front-matter and activate only when Claude reads matching files:

| Rule | Applies to | Content |
|---|---|---|
| `code-style.md` | `src/**` | Code style — defers to `tasks/lessons.md` for stack-specific conventions |
| `testing.md` | `tests/**` | Unit, integration, and acceptance test rules |
| `test-philosophy.md` | `**/*` | Testing philosophy — 3 levels of testing (unit, integration where parts meet, end to end for critical journeys), each behaviour tested once, unit tests under 1 second, mandatory test strategy, verify commands must include tests |
| `security.md` | `**/*.{cs,ts,js,py}` | No hardcoded secrets, parameterized queries |
| `documentation.md` | `docs/**`, `*.md` | Don't modify architecture docs |

The other 11 are always-referenced convention docs, not path-scoped:

| Rule | Content |
|---|---|
| `agent-handoff.md` | The `STATUS:` line every agent's report starts with, how the main session routes on it, and never re-reading an agent's work |
| `app-modules.md` | How an app the harness builds is split: one business area per module, the map, and the check in its tests |
| `autonomous-mode.md` | The one-gate default, the self-answer rule after it, never shrinking scope, pause-anyway triggers, decisions log |
| `background-work.md` | Never end a turn, summarise or STOP while background agents or commands are still running |
| `deferrals.md` | The ship test, and why every deferral is a tracker item, not a sentence |
| `git-worktrees.md` | Worktree naming, lifecycle, and cleanup conventions |
| `modules.md` | What a module is, its interface, who owns an agent, the architecture map and the boundary check |
| `next-task.md` | Live-check procedure for "what's next" questions across tracker + local sources |
| `phase-markers.md` | The `phase.md` marker contract written at every subagent boundary |
| `progress-tracking.md` | `TodoWrite` as the in-session mirror of the durable story plan; a task is ticked only once its review passes |
| `wave-execution.md` | Shared working directory — build agents run in it with no isolation; branch check, the run's starting tree, restore-on-failure, foreign work at startup |

---

## Tracker adapters

Skills don't know if you use ADO, GitHub, Todoist, or the local file tracker. The adapter layer abstracts it:

```
skill → trackers/active/get-issue.sh → ado/get-issue.sh  (or)  github/get-issue.sh
```

All four tracker adapters (ADO, GitHub, Todoist, local) implement the same 8-script interface:
- `get-issue.sh <ID>` — Returns work item details
- `get-issue-children.sh <ID>` — Returns child tasks
- `get-sprint-issues.sh <SPRINT_NUM>` — Returns all sprint issues
- `create-issue.sh "<title>" "<body>" "<label>"` — Creates a new issue or work item
- `add-label.sh <ID> "<label>"` — Adds a label/tag to an issue or work item
- `remove-label.sh <ID> "<label>"` — Removes a label/tag from an issue or work item
- `close-issue.sh <ID> ["<reason>"]` — Closes/completes an issue or work item
- `list-issues.sh` — Returns all open items as a JSON array

(The GitHub adapter is a superset — it ships 15 scripts, adding project/milestone/sub-issue helpers on top of the shared 8.)

To add a new tracker (Linear, Jira): implement these 8 scripts and drop them in `trackers/your-tracker/`.

### Code-platform adapters (pull requests)

Pull request operations live in a **separate** `code-platform/` layer, independent of the task tracker. Skills like `/babysit-pr` call `code-platform/active/<script>`. Each backend implements the same 6-script interface:
- `get-pr-review-threads.sh <PR_ID>` — Returns unresolved review threads
- `reply-pr-thread.sh <PR_ID> <THREAD_ID> "<text>"` — Posts a reply
- `resolve-pr-thread.sh <PR_ID> <THREAD_ID>` — Resolves a thread
- `get-merged-pr.sh <BRANCH>` — Lists the merged PRs of a branch (the session-start worktree cleanup offers a worktree for removal only when its PR is merged; the worker reads it for its history cleanup, and in place of `get-branch-prs.sh` where a harness has none yet)
- `get-branch-prs.sh <BRANCH>` — Lists every PR of a branch, open, merged or closed (`/implement` reads it too, before each push of a Feature; the worker reads it to show a Feature as In PR or Merged, and starts a waiting Feature only once you have said that each Feature it waits for is finished, or, where nothing of one ever came in, its task is closed)
- `get-pr-checks.sh <PR_ID> [<CHECK_NAME>]` — Lists a PR's CI checks, or prints one check's log (`/implement` waits on it for a suite only CI can run)

Three backends ship: `github`, `azure-repos`, and `none` (fails loudly when no platform is configured).

### Passwords and keys in commits (optional: `gitleaks`)

`/implement` pushes its branch once before the PR, right before it opens (a later CI fix or added story is pushed to the open PR). When [`gitleaks`](https://github.com/gitleaks/gitleaks) 8.19 or newer is installed, it also scans everything it commits, and every commit it is about to push, and stops on a find. Installing it is worth it; a run never installs it for you, and without it the run says `not scanned for passwords`. A commit message and a Feature's PR text are scanned too. A push also stops when only the branch's own `gitleaks:allow` comment, `.gitleaksignore` line or `.gitleaks.toml` hides a find from the settings of `origin`'s default branch, unless you approved that one find. A clean scan means "nothing found", not "nothing there": kinds `gitleaks` does not know, an ordinary-looking password, one inside a picture or an archive and one in a UTF-16 file are not caught. The scan before a commit does not see into a file git treats as binary; the scan before the push does. With git older than 2.36, a value added only while resolving a merge made outside the run is not caught either, and a push of merges says so.

---

## Handoff contracts

Each story gets structured state files that pass between phases:

```
tasks/stories/<story-id>/
├── brief.md           ← Phase 1 output (understanding, source requirement lines, open questions)
├── plan.md            ← Phase 1c output (Demo, probes, one "## Story #<id>" section with the criteria and their proofs)
├── executor-state.md  ← the saved state (step, review round, red evidence), updated at every step
├── evaluation.md          ← Phase 3.6 output (evaluator findings + verdict)
├── acceptance.md          ← Phase 3.6 output (acceptance criteria PASS/FAIL + verdict)
├── architecture-review.md ← Phase 3.6 output (architecture drift + NFR compliance)
└── security-review.md     ← Phase 3.6 output (security findings + PHI/PII risks)

tasks/coverage/
├── <doc-slug>.md          ← /plan-features: every requirement line of a document → the story that owns it
└── <doc-slug>.audit.md    ← /coverage-audit: each line Built / Partly / Missing against the code
```

This prevents goal drift, makes debugging easier, and lets the evaluator check work against the original plan.

---

## Task files

The installer creates task files under `tasks/` based on your workflow pack. All task data is per-developer and gitignored — it is not committed to the repo.

### Solo pack
| File | What it holds |
|---|---|
| `todo.md` | Auto-generated task dashboard *(never hand-edit)* |
| `notes.md` | Code conventions, git rules, decisions, known fixes, scratchpad |
| `sessions.jsonl` | Append-only session log *(auto-generated)* |

### Enterprise pack
| File | What it holds |
|---|---|
| `todo.md` | Auto-generated task dashboard *(never hand-edit)* |
| `lessons.md` | Git rules, code conventions, known fixes, Code Rabbit patterns |
| `notes.md` | Session narrative, scratchpad |
| `pr-queue.md` | All branches, PR numbers, merge status |
| `flags-and-notes.md` | Blockers, decisions, open questions |
| `tracker-config.md` | Personal pointers: Todoist project, sprint naming, resource names |
| `people.md` | Team member roles + waiting-on *(optional)* |
| `sprint<N>.md` | Sprint master status table *(one per sprint)* |
| `sessions.jsonl` | Append-only session log *(auto-generated)* |

In **local mode**, task files also appear in `tasks/issues/` (one `.md` per task). See [Where does your task list live?](#where-does-your-task-list-live) above.

---

## Customization

### Works out of the box
`/implement`, `/plan`, `/babysit-pr`, `/sprint-plan`, `/debug`, `/evaluate`, `/prd`, `/prd-critique`, `/pa`

### Needs configuration
- **`/deploy`** — Fill in cloud resource names in `tasks/tracker-config.md` (enterprise) or `tasks/notes.md` (solo).
- **`/local-test`** — Fill in the "Test Commands" section of `tasks/lessons.md` with your stack's build/test/integration commands. The skill is stack-agnostic and reads commands from there.
- **`/prd` output mode** — The installer asks where PRDs should live (file, tracker, or both). To change later, edit `prd_mode` in `tasks/tracker-config.md` (enterprise) or `tasks/notes.md` (solo). Options: `file`, `tracker`, `both-file-canonical`, `both-tracker-canonical`.
- **`compliance-owners.md`** — If your project handles regulated data (PHI/PII/SOC 2), fill in `tasks/compliance-owners.md` with your org's Privacy Officer and Security Lead. Skills like `/decision-brief`, `/architect`, and `/architect-critique` use these names for sign-off fields and will warn if the file is missing.
- **Task files** — Add your project's code conventions, known fixes, and build commands.

### Stack-agnostic
The harness works with any tech stack. Agents read conventions from `tasks/lessons.md` — customize that file for your language (.NET, Node, Python, Go, etc.). The example `lessons.md` ships with .NET/C# conventions as a starting point.

---

## Repository structure

```
claude-code-harness/
├── skills/           ← 33 skills
├── agents/           ← 23 agents (20 sub-agents + 1 main-session operator + 2 role identities)
├── hooks/            ← 12 hook scripts
├── rules/            ← 15 rule files (5 path-scoped)
├── trackers/         ← 4 tracker adapters: ado, github, todoist, local (8 scripts each; github is a 15-script superset)
├── code-platform/    ← 3 PR backends: github, azure-repos, none (6 scripts each)
├── templates/tasks/  ← blank task files for new projects
├── examples/         ← filled-in examples (GitHub + .NET)
├── install/          ← interactive installer
├── worker/           ← local background worker (TypeScript): the board, live updates, Feature detail, the Up next list, planning runs, approvals and builds on 127.0.0.1
├── desktop/          ← desktop app (Electron, Windows and Mac): every project's Features from the worker, read-only but for the answers to "Is it finished?", Pause, Park and Resume; starts the worker and brings it back; keeps logs
├── scripts/          ← maintainer tooling: dogfood links and the boundary checks `npm test` runs
├── CONTEXT.md        ← architecture map, domain glossary and codebase conventions
├── LICENSE           ← MIT
├── VERSION           ← current version number
├── CHANGELOG.md      ← release history
├── README.md         ← this file
├── CONFIGURE.md      ← manual configuration reference
└── CONTRIBUTING.md   ← how to add skills, agents, or trackers
```

---

## When the desktop app breaks: its logs

The desktop app and the worker each write a log, in `~/.harness/logs/` (`<HARNESS_HOME>/logs/`): `app.log` and `worker.log`, with starts, stops, crashes and errors. When the app cannot recover, the window names the file. Nothing is ever sent anywhere, so when something breaks, send the two files (and their older copies, `app.1.log` and so on) by hand.

Keys, passwords, tokens and patches are left out. The paths of files on your computer, local addresses and the names of functions in error stacks stay in, so whoever you send the logs to sees those.

---

## Key design decisions

- **Human gates everywhere** — Nothing advances without your explicit "go". Not an autonomous agent — a supervised one. The optional per-run `--autonomous` flag doesn't change that stance — it MOVES the single human gate to the PR (opened non-draft, never auto-merged), it never removes it.
- **3-attempt rule** — If something fails 3 times, stops retrying and invokes `/debug` for root-cause diagnosis. Prevents infinite loops.
- **File-based state** — `tasks/` files are the source of truth. No database, no external service. Git-friendly, diff-friendly, human-readable.
- **Adversarial evaluation** — The evaluator agent has a different prompt than the builder. It tries to break things, not defend them. Prevents self-evaluation bias.
- **Model routing** — Opus for thinking, Sonnet for typing, Haiku for data gathering. Saves cost without sacrificing quality.
- **Tracker abstraction** — Same 8-script interface across all 4 tracker adapters (ADO, GitHub, Todoist, local). A separate `code-platform/` layer (github, azure-repos, none) handles pull requests with its own 6-script interface. Adding a new tracker = implementing 8 shell scripts.

---

## License

MIT — see [LICENSE](LICENSE).

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add skills, agents, hooks, or tracker adapters.

---

## Contact

Questions, feedback, or just want to chat about the harness? Find me on X: [@anudeep_2806](https://x.com/anudeep_2806).
