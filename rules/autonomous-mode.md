# Autonomous Mode — Inherited Convention (Harness Rule)

This file is the **single source of truth** for how autonomous mode behaves across the harness. The
`--autonomous` flag is declared on the **orchestrator only** (`/implement`, the one build skill since
ADR-0001). Every sub-skill and agent an orchestrator invokes **inherits** the mode; sub-skills
have **no `--autonomous` flag of their own** (grill decision, fork 6).

**Explicit autonomous entry points.** Autonomy always begins at an *explicit* signal (never assumed —
see "How the mode is inherited" below). There are three kinds: a person **approving `/implement`'s
plan gate** (every run, from that moment to the PR), `--autonomous` on an orchestrator (the whole
forward flow), and `--rework <PR#>` on `/implement` (the reject-loop that re-enters an open PR). Each
is a direct human act whose presence *is* the signal, so each runs under the self-answer rule
without contradicting "autonomy is only ever inherited from a signal" — the approval or the flag is that signal.
For a Feature, approving the plan gate means a reply to it, `/implement --resume <fid>` run after the gate was shown (`gate-shown: yes` in `feature-state.md`), or the approval given in the app (the worker runs `feature-state.js approve`); each route approves only once every question is answered or the person said to take every recommended answer (a `did-not-run` question aside). A resume of a Feature whose gate was never shown approves nothing, and a single story's plan is never approved by a resume. The approval is made by `feature-state.js approve` (`--story <id>` for a single story, which a resume never runs).
`--rework` is **not** a second `--autonomous`-style flag on sub-skills; it is a mode selector on the
orchestrator that happens to imply autonomous semantics. A rework run is keyed by PR number and has no
story workspace, so its decisions log stays inline (see the decisions-log section).

**Location:** `rules/autonomous-mode.md` (installed alongside `.claude/skills/`; the `.claude/` copy
is a symlink to this file).
**Referenced by:** `skills/implement/SKILL.md`, `skills/tdd/SKILL.md`, `skills/debug/SKILL.md`, `skills/local-test/SKILL.md`.

---

## What autonomous mode is

**The one-gate default.** Every `/implement` run asks its questions once. Understand, Goal and Plan
run back to back and end at **one plan gate**: the plan, the coverage of the source requirement lines,
and every open question with a recommended answer. Once a person approves it, the run is autonomous:
build, local tests, review, the fix loop and the PR run with **no further STOP**, under the self-answer
rule below. A Feature run works the same way: its plan approval is its gate. `--step` (opt-in) brings
back a stop after the brief, the goal, green and before the push, for a person who wants to watch.

**What `--autonomous` adds:** the plan gate approves itself when it has nothing to ask (no open
question, no unmapped source line, and no `ask:` or `split:` line (an interface change, a new dependency, a promise at risk or a story touching more than three modules is always one)) and logs that.
An interface change is always something to ask (`rules/modules.md`). With anything to ask, it stops like any other run.
Nothing else differs.

**A story the person adds** to an approved Feature (`/implement <fid> --add`) has a plan gate of its own: an added
story at its plan gate is approved like any other, under the same rule.

Autonomy changes *only whether the flow pauses* — it changes nothing about *what work is done*: every
phase, the goal definition, the e2e gate, local tests, and all safety machinery still run. The PR is
the human gate at the end.

---

## The self-answer rule (the core of the mode)

At every point where the flow would otherwise STOP and wait for a human:

- If the decision is **reversible** AND there is a clear recommended option → **take the recommended
  option, do not wait**, and append one line to the **decisions log** (below).
- Otherwise → **pause and ask.** This is the only thing that stops an autonomous run mid-flight.

## Never shrink scope — not self-answerable, in any mode

A question about **what** to build is never a reversible decision, however small it looks. Never
self-answer, and never log as a decision:

- **reading a requirement more narrowly than it is written** — it says "the views board goes away"
  and the run removes it from one screen of two;
- **doing part of a requirement and deferring the rest**;
- **choosing between two readings** of a requirement.

These are collected and asked **at the plan gate**, each with a recommended answer (normally the full,
literal reading). One that only surfaces mid-build is the **scope narrowing** pause-anyway trigger
below. This holds with or without `--autonomous`. A real run (2026-11-03) took the narrow reading of
exactly that line, logged it as "reversible", and shipped the gap; reversible means *how*, never
*how much*.

## Pause-anyway triggers

An autonomous run stops and asks the human on any of these, regardless of the self-answer rule:

- **Contradiction** — the task, brief, or code conflict in a way you cannot reconcile with a
  recommendation.
- **Irreversible action** — anything destructive or hard to undo (deleting data, force-push, history
  rewrite, dropping a table, etc.). Committing and pushing your *own* branch and opening a PR are
  reversible and non-destructive; force-push is not.
- **Scope change** — the work turns out materially larger or different than the approved brief/goal.
- **Scope narrowing** — a requirement would be read more narrowly than written, done in part, or
  read one of two ways (above).
- **A clash with the base branch** — two changes meet and git cannot merge them; `/implement` asks every one.
- **A password scan's find** — whether a find is a real password or key is never self-answered; the run asks
  (a clear find not yet committed is simply taken out, which decides nothing).
- **A suite that cannot run** — opening a PR with a suite that did not run is never self-answered; only the
  person's explicit yes allows it. `/implement` first tries to get the suite running.
- **A push that fails, a password scan that fails twice, or CI that did not answer in time** — `/implement`
  never opens or finishes a PR over one of these.
- **A PR closed without merging, or merged with only a push still left** — `/implement` asks and pushes nothing.
- **3-failed-attempts** — the 3-attempt rule fires (route to `/debug`, which itself runs inherited-
  autonomous; see "How `/debug` behaves" below).
- **Missing dependency** — a skill, agent, script, or tracker adapter the flow names by identity is
  not installed. **Never substitute a replacement.** A named agent definition *is* a quality contract
  (its system prompt encodes the planning structure, builder discipline, or review checklist the
  phase depends on); swapping in a `general-purpose` agent with an improvised prompt silently changes
  *what work was done*, not just how it was done — so it fails the reversibility test no matter how
  close the substitute looks. Same for a missing skill or tracker script: stop and report the exact
  missing identity and the phase that needed it. This is a harness defect, not a decision — route it
  to `/improve-harness` once unblocked.

**A red test the run did not break** (`/implement`): a small repair is self-answered and is not a scope
change, even in a module the plan does not list. In a Feature at most one added story is built without
asking, for a repair of 3 points or less; it is not a scope change either, and is logged as
`Added story #<id>: repairs <test>`. A bigger one is asked: more than 3 points, a second added story, a
repair that turned out bigger than estimated, or a run with no Feature. An `ask:` or `split:` line of an
added story is asked first.

A job that still **FAILs** after the 3-attempt rule and `/debug`, or reports **BLOCKED**, also halts the run — that is a genuine block, not a checkpoint. One carve-out, and only one: a test that passes before its code exists because **the behaviour already exists** is self-answered, not halted. It is recorded as `shape: already-met` with the existing code as `path:line` (`skills/implement/bin/red-evidence.js` refuses it without one); the main session opens that code, confirms it is real code and not an empty shell, logs one decisions-log line, and the test stays as a regression test. A test that passes for any other reason goes back to the builder (the story loop), and any other BLOCKED halts.

---

## The decisions log

Keep a running list of every self-answered decision. **Sink:** append to
`tasks/stories/<id>/decisions-log.md` (create it if absent) — one line per decision:

```
- <question> → <chosen option> (reversible; <one-line why>)
```

The line's one ` → ` is the one before the chosen option: write any other arrow as `->`.

Both the orchestrator and every inherited sub-skill/agent append to the **same** file. The
orchestrator's PR step renders it verbatim (to fit GitHub's PR body limit, only questions and reasons are shortened and decisions left out with a count; an answer or decision is never cut) under a **"Decisions made on your behalf"** section, so the
reviewer sees every reversible call made without them. `feature-state.js approve` also writes the person's own answers at the plan gate into this file, each starting "[plan-gate] " after the dash and ending "(the person's answer at the plan gate)" or "(recommended answer taken at the plan gate)"; those lines are not decisions made on the person's behalf, so the PR step renders them under their own heading, **"Your answers at the plan gate"**. Only `feature-state.js approve` starts a decisions-log line with `[plan-gate] `; no other writer (the orchestrator, an agent) ever does. The orchestrator also logs the person's answer to each `pause-<n>` question asked during the run, as a line starting `[pause-<n>] ` after the dash, with no `#<sid>:` in front; those are not decisions made on the person's behalf either, so the PR step renders them under **"Your answers during the run"**, after the plan gate's. If a run has no story workspace (see below),
keep the log inline in the conversation and hand it to the PR step directly.

**In a Feature run (`/implement` Feature mode) there is one log:
`tasks/features/<fid>/decisions-log.md`.** Stories are built one after another, so one file has one
writer at a time (ARCHITECTURE.md §4). The orchestrator and every agent it starts append to it, and
each line about a story starts with `#<sid>:` (except the person's `[plan-gate]` and `[pause-<n>]` lines, which keep their marker at the start); the orchestrator's own decisions (the self-approved
plan, for example) carry no prefix. The PR step renders it as it stands, with the same exception.

---

## How the mode is inherited (the mechanism)

A sub-skill or agent is a prompt, not code — it "inherits" the mode by **detecting a signal**. Two
signals, checked in this order:

1. **Invocation context (primary).** When an autonomous orchestrator (any `/implement` run past its
   plan gate) invokes a sub-skill or spawns an agent, it states in the invocation: *"This is an
   autonomous run — self-answer your checkpoints per `rules/autonomous-mode.md` and append decisions to
   `tasks/stories/<id>/decisions-log.md`."* The sub-skill honors that.
2. **Durable marker (for standalone resume).** The orchestrator writes `run-mode: autonomous` into
   `tasks/stories/<id>/executor-state.md` once the plan gate is approved (from the start under
   `--autonomous`; never under `--step`). A run carried on against an existing story
   (`/implement --resume <id>` after a crash) reads that marker and inherits the mode even though no
   live orchestrator is present.

**Default = interactive.** A skill invoked directly by a human with **neither** signal present runs
with all its normal STOP checkpoints. Autonomy is never assumed — it is only ever triggered by an
explicit signal. Alongside the two inheritance signals above, a **human-typed autonomous entry flag is
itself an explicit signal**: `--autonomous` on an orchestrator, or `--rework <PR#>` on `/implement`,
each turns that same run autonomous directly (no upstream orchestrator required) — this is consistent
with "never assumed," because the flag the human typed *is* the signal. Skills that do not operate on a
story workspace (`/tdd`, `/debug` when run standalone) can only inherit via signal 1; run directly by a
human with no flag they stay interactive, which is correct.

---

## No-op skills and agents

Some invoked components have **no human checkpoints** and therefore need no autonomous behavior — the
mode passes through them unchanged:

- **`/local-test`** — pure verify-and-report; always reports its result back to the caller.
- **Report-only review agents** — `evaluator-agent`, `acceptance-test-agent`,
  `architect-reviewer-agent`, `security-reviewer-agent`. They return findings; they never pause for a
  human. The **fix-vs-skip decision on their findings** lives in the orchestrator and is self-answered
  there (a finding at/above the confidence threshold → fix and log; below → skip and log) — **subject
  to the ship test in `rules/deferrals.md`**, which is not self-answerable away. Before skipping any
  finding, ask whether the change behaves incorrectly for its *real configured inputs* without it. A
  Yes means the run is about to ship something broken, which fails the reversibility test: fix it
  in-run, and if it cannot be fixed in-run, that is a **contradiction** pause-anyway trigger, not a
  logged decision. A No is self-answerable — register the deferral as a tracker item, log the line,
  carry on. A finding that a **source requirement line** is unmet or met only in part is never
  skipped or deferred by the run: it is fixed, or it is the scope-narrowing trigger.

These are documented as no-ops so it is explicit that "propagation" reached them and there was
nothing to change.

---

## How `/debug` behaves under inherited autonomy

`/debug` is the destination of the 3-attempt rule, so its inherited behavior is deliberate:

- It **self-drives** the diagnosis: build the deterministic feedback loop, then self-select and test
  hypotheses **one at a time**, reverting on failure. Each hypothesis test is reversible *because* the
  feedback loop is deterministic, so it is self-answerable.
- It **pauses (genuine block)** only when it cannot build a deterministic signal, or when all
  hypotheses are exhausted (its 3-failed-hypotheses escalation).

This preserves "pause only when genuinely blocked": the orchestrator's 3-attempt → `/debug` route
tries a deterministic diagnosis first, and escalates to the human only if `/debug` itself cannot
resolve it.

---

## One-line pattern for skills

> This skill has no `--autonomous` flag. When it detects an inherited autonomous run (invocation
> context, or `run-mode: autonomous` in the story's `executor-state.md`), it self-answers its own
> STOP checkpoints per the self-answer rule above, logs each decision to the story's
> `decisions-log.md`, and pauses only on a pause-anyway trigger. It never self-answers a question
> about how much to build (scope narrowing). With neither signal it runs interactively, exactly as
> before.
