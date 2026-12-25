# Deferrals — Harness Rule

This file is the **single source of truth** for what "deferred" means in this harness: when a skill is
allowed to ship something unfinished, and where that unfinished thing has to live so it comes back on
its own.

**Location:** `rules/deferrals.md` (installed alongside `.claude/skills/`; the `.claude/` copy is a
symlink to this file).
**Referenced by:** `skills/implement/SKILL.md`, `skills/evaluate/SKILL.md`,
`skills/sync-tracker/SKILL.md`, `rules/autonomous-mode.md`.

---

## The two failures this rule exists to prevent

1. **Mislabeling** — a defect that makes the shipped change behave incorrectly *right now* gets written
   up as a "follow-up" or "known gap", and ships. The bookkeeping looks impeccable and the feature is
   broken.
2. **Evaporation** — a genuine deferral is recorded as prose in a PR body, a decisions log, or a notes
   file. Nothing re-reads those. When the last tracker item closes, the tracker looks empty and every
   deferred item silently ceases to exist.

The first is a severity failure and the second is a memory failure. They are independent, and both
have to be closed or "deferred" stays a synonym for "forgotten".

---

## The ship test (apply BEFORE writing the word "deferred")

Ask exactly one question:

> **With this item left undone, does the change we are about to ship behave incorrectly for its real,
> configured inputs?**

- **Yes → it is not a deferral. It is a blocker.** Fix it, or do not ship the change. There is no
  third option and no severity label that converts a Yes into a No.
- **No → it is a genuine deferral.** Register it (next section). Never leave it as prose alone.

**A requirement the work was asked to deliver is not the run's to defer.** When the item is a line
the story or Feature was traced to — a source requirement line, an acceptance criterion, the Demo —
leaving all or part of it undone changes *what* is delivered, not *how*. Only a person can approve
that: ask at the plan gate, or pause mid-build (`rules/autonomous-mode.md`, "Never shrink scope"). The
ship test applies to everything else a review raises.

**A red test is never deferred by the run, whoever broke it; only a person can choose that.** One this run
did not break is still repaired: a small repair at once, one added story in a Feature for a repair of 3
points or less, anything bigger after asking. A new Feature or section is registered only by a person's answer
(`skills/implement/SKILL.md`).

**A suite owed by CI is unfinished work, not a deferral.** The PR may open while only CI can run a suite, but the
work is finished only when that CI run passed and really ran the tests (`skills/implement/SKILL.md`).

**When the change introduces a NEW input, ask the question of its intended use, not of today's
config.** A brand-new option, flag or environment variable is by definition declared nowhere yet, so
every finding about it answers "No" vacuously — the code is unreachable, therefore it cannot misbehave
— and the rule certifies the defect as safe *because the feature has not shipped yet*. That is
backwards, and it is the one case where the ship test reliably gives the wrong answer.

Observed in a real run: a security review found that a new environment variable could forge extra
frontmatter fields in a created issue, correctly reached "No" because nothing declares that variable
yet, and then wrote "if anything here is taken in-run, take those two" — the rule fighting the
reviewer's own judgement. The fix was one line and was taken in-run.

So: for a new input, the question is whether the change behaves incorrectly **for the inputs it is
being built to accept**. A defect that becomes live the first time anyone uses the feature is a
blocker, not a deferral.

Three clarifications settle most real cases:

- **"The tests pass" is not evidence of a No.** Tests can encode the defect — a fixture that uses a
  value the system never actually uses will go green over a broken path forever. Answer the question
  against the project's **real configured values** (the roster, config files, env, the model or
  endpoint actually declared), not against test inputs.
- **The effort of the *ideal* fix is irrelevant.** "Doing this properly needs a schema change" is a
  statement about the ideal fix, not about the minimum fix. If a one-line correction makes the shipped
  behavior right, the one-line correction is the blocker and the schema change is the deferral. Split
  them and treat each on its own answer to the ship test.
- **A review agent's `ADVISORY` label is an input, not a verdict.** The agents rank findings by
  confidence and severity; they do not know what the project has configured. The ship test is applied
  by the orchestrating skill, over the agent's label, on every finding it is about to skip.

Record the answer, not just the conclusion — see *What a deferral record must contain*.

---

## Registration — a deferral is a tracker item, not a sentence

**At the moment of deferring**, before the PR is opened, create the tracker item:

Write the title and the body to temp files under the system temp directory and pass them as
`"$(cat <file>)"`, never as inline text:

```bash
TRACKER_ITEM_TYPE=<Bug|Task> bash .claude/trackers/active/create-issue.sh "$(cat <title-file>)" "$(cat <body-file>)" "deferred"
```

`TRACKER_ITEM_TYPE` is `Bug` when the undone item is a defect (the code does something wrong) and
`Task` otherwise. Without it the item reads `**Type:** Unknown`, and a deferred bug loses the
test-first treatment every bug fix gets (`rules/test-philosophy.md`).

The adapter is mode-agnostic — this is the same call in local, tracker, and both mode, so a deferral
lands in a place `/plan` and the `rules/next-task.md` live check already query. That is the whole
mechanism: **the open tracker item is the deferral; the prose is only its description.**

Then, and only then, write it in the PR body — **with the id it was registered under**:

```
- Model→window sizing moved into the roster schema — #123
```

A "Deferred / follow-ups" bullet with no tracker id is a defect in the run, not a record. If the
tracker call fails (adapter missing, auth expired, offline), that is a **missing dependency** — say so
explicitly in the PR body and to the human; do not silently downgrade the item back to prose.

---

## What a deferral record must contain

The tracker item's body carries three things, in this order:

1. **What is undone** — the concrete missing work, not the symptom.
2. **What it costs while undone** — the observable consequence, in behavior. "Silently uses a 200k
   default" is a description; "recycles context at 16% occupancy on the configured model" is a cost.
3. **The ship test answer and why** — the No, with the reason it is a No. This is what a future reader
   (or a later sweep) needs in order to re-check the judgement instead of re-deriving it.

Link back to the originating PR or story id so the context is recoverable.

---

## Orphan sweep

Deferrals recorded before this rule — or by a run that skipped it — live as prose in PR bodies,
`tasks/notes.md`, and `tasks/stories/*/{decisions-log,evaluation}.md`. `/sync-tracker` harvests them:
it scans those sinks for deferral language, drops any line already carrying a tracker id, and offers
the survivors for registration. The sweep **proposes; it never registers silently** — each survivor
gets the ship test applied by a human or the orchestrating skill before it becomes an item, because a
sweep is exactly where a mislabeled blocker would otherwise be laundered into a backlog task.

---

## Under autonomous mode (every run past its plan gate)

The fix-vs-skip decision on review findings is self-answered by the orchestrator
(`rules/autonomous-mode.md`), except for a finding that a requirement the work was asked to deliver is
unmet or met in part: that is fixed, or it is the scope-narrowing pause, never a logged deferral. The ship test is **not** self-answerable away: a Yes means the change is
shipping broken, which fails the reversibility test, so it is fixed in-run — and if it cannot be fixed
in-run, it is a **pause-anyway trigger** (a contradiction between the goal and what the code does), not
a logged decision. A No is self-answerable: register the item, log the decision, carry on.

---

## One-line pattern for skills

> Before deferring anything, apply the ship test in `rules/deferrals.md` — if the shipped change
> behaves incorrectly for its real configured inputs without it, it is a blocker, not a deferral.
> A requirement the work was asked to deliver is never deferred by the run, only by a person. Every
> surviving deferral is registered as a tracker item at defer-time and referenced in the PR by
> its id; a deferral bullet with no id is a defect in the run.
