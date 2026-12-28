# ADR-0005 — Stories are built one after another on the Feature branch

- **Status:** accepted (2026-11-03): built in F72
- **Amended by F73 #83 (2026-11-04):** there are no waves and no executor in a standalone run either: it builds its one story with the same story loop (`story-builder`, `suite-runner`, `story-reviewer`) as a Feature, so the wave rules' pre-wave checks do not apply to it.
- **Amended by Feature #6j2VQGR4Wq42V4g2, story #6j2VQwhfrHJfqMm2 (2026-12-22):** nothing is pushed while the stories are built: the branch is pushed once, after the full review and right before the PR. The run never rewrites a commit, not even to take a password out of it.
- **Amended by Feature #6j2VQGR4Wq42V4g2, story #6j2VQxWmqhjFC5CR (2026-12-22):** just before the PR, `origin`'s base branch is merged into the Feature branch, so the branch also carries a merge commit beside the one commit per story. It is a merge, never a rebase. Every clash is asked, and no PR opens while the branch is behind. The script commits that merge itself, so the safety hook does not ask for it: the merge is local until the run's push, one that stops on a clash or is left open by a stopped run is undone, and the person approved the plan.
- **Amended by Feature #6j2VQGR4Wq42V4g2, story #6j2VR38QPm6PH6GR (2026-12-22):** a story is committed when its scoped tests are green, except tests recorded in `red-tests.json`, with evidence from a run on the base branch, as not caused by this run. A small repair of one gets its own `fix:` commit beside the story's commit.
- **Amended by Feature #6j2VQGR4Wq42V4g2, story #6jFMG2jhrRmmHXr2 (2026-12-22):** the one push before the PR is not the last: once the PR is open, a fix after a red CI run, a small repair, or a story added then, is pushed to the same branch, never forced.
- **Amended by Feature #6j2VQGR4Wq42V4g2, story #6jFMG2cWmqMpqv92 (2026-12-22):** one story may be added to an approved Feature plan without asking, to repair a test the run did not break, and more only on the person's answer. An added story is built next, ahead of the stories not yet started, so the order is the approved plan's with that story put in.
- **Amended by Feature #6j2VQPRQQ8Xff9r2, story #6jG5GQXGgM2jvqH2 (2026-12-27):** the person may add a story to an approved Feature, also after its PR was merged. It has a plan gate of its own, changes no approved section and keeps one commit per story; a merged story is never built again.
- **Amended by Feature #6j2VQPRQQ8Xff9r2, story #6jG5GQg448pJxmJ2 (2026-12-27):** when a Feature's PR is merged and stories are still to be built, added or left over, they go out in a new PR from the same branch, with `origin`'s base branch merged in first and one push before it. Never forced, never main, one commit per story.
- **Date:** 2026-11-03
- **Decided by:** Anudeep Sharma (F72 plan gate)
- **Modules:** implement, story-builder, suite-runner, story-reviewer, story-pr-agent, story-understand-agent, implement-planner-agent
- **Supersedes:** [ADR-0002](0002-story-worktrees.md) (a worktree per story) and [ADR-0003](0003-orchestrator-only-merger.md) (merge each story, tested, before commit)

## Context

ADR-0002 and ADR-0003 ran a Feature's independent stories in parallel, each in its own worktree with
its own runner, and merged each one into the Feature branch after a test. It worked, but it cost too
much. A real Feature run spent 70 to 90 agents and used a 5-hour usage window in about an hour.
Most of that was fixed cost per story (a runner, a planner, executors, two reviewers, retries), paid
once per story, plus the same again for the Feature panel.

The Software Factory's `work-feature` builds stories one after another on one branch, with one commit
per story, and it has been the cheaper and steadier model. The harness had drifted from it, so this
decision also restores parity with the Software Factory.

## Decision

We will build a Feature's stories **one after another, in plan order, in the one Feature worktree, on
the Feature branch**. There are no story worktrees, no story branches, no story runner and no merge
step.

- **One commit per story**, with the trailer `Story: #<sid>`. A story is committed only when its scoped
  tests are green on the final state.
- **The main session does the coordinating**, on Sonnet. `story-builder` writes the tests, then the code;
  `suite-runner` runs the suite and shows red, then green; `story-reviewer` reviews. That is about six
  agents per story, plus fix rounds. Opus is kept for the jobs that need judgement.
- **Parallel only across Features.** Two Features side by side, each in its own Feature worktree, is
  built (story #82): one session per Feature, in the home folder ([ADR-0006](0006-one-session-per-feature.md)).
  Stories inside a Feature never overlap.
- **Resume reads the `Story:` commits.** A story with its commit is done and never redone.
- **The sequence is proven** by `feature-state.js sequence`, which reads the Feature's progress
  log and reports any two stories that were in flight at the same time.
- The wave-execution ban on `isolation: "worktree"` stays. A Feature's stories have no waves and no
  executors, and since F73 #83 neither do standalone runs: the story loop builds both. What stays of the
  wave rules is the branch check, the ban on `isolation: "worktree"`, and restore-before-retry for a
  failed job's files.

## Consequences

- **No per-story isolation.** A story's half-done edits sit in the same folder as the next story's. The
  fix is the discipline: commit a story only on green, stage by path, and check the branch before each
  story.
- **A stuck story holds only its dependents.** Stories that do not depend on it are still built and
  committed, one at a time. The run stops for a person when only held stories remain.
- **Fewer agents, and an expected lower usage rate.** The per-story runner, the per-story planner and the
  per-merge test are gone. The measured numbers come from the run report once a Demo has run
  (ARCHITECTURE.md §3).
- **A slower wall clock** for a Feature of independent stories, because they no longer overlap. This is
  the price, accepted for the token cost.
- The disk, restore and config-copy cost of many worktrees is gone: one Feature worktree.
- `rules/wave-execution.md` and `rules/git-worktrees.md` lose the story-worktree text.
- ADR-0004 (work folder and state folder) is unchanged: the builders still get both.

## Trade-offs considered

| Alternative | Why rejected |
|---|---|
| Keep ADR-0002 and lower the number of parallel stories | the fixed cost per story (runner, planner, reviewers) stays; only the rate changes, not the total |
| Stories in parallel in one folder | build scratch collides and the commits and reviews get mixed |
| Squash all stories into one commit | loses the per-story history that resume depends on |
| Stay with the old model for large Features only | two build paths to keep correct, for a saving we can get by one |
