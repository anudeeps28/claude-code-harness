# Executor state — story STORY_ID

run-mode: interactive
skill: implement
flags: [the flags this run was started with]
branch: implement/STORY_ID
base: [git rev-parse HEAD when the build began]
step: tests
updated: YYYY-MM-DDTHH:MM:SSZ
gate-shown: no
plan-approved: no
tests: [passed]/[passed+failed]   (a standalone run only; written at the commit step)
ci-owed: [suite] = [check name]   (only for a suite left to CI, one line each)

<!-- `step` is the step in flight, the one `/implement --resume` starts again: understand, goal, plan,
     interface, tests, red, code, green, review,
     commit, local-test, panel, e2e-gate, pr, and done once the PR
     is open and CI owes nothing (interface runs only with an approved Interface change). While `step` is review,
     a `round: <n>` line says which review round (1 to 5). There is no per-task table: the story is
     the unit. The orchestrator overwrites the header at every step boundary, keeping `gate-shown`,
     `plan-approved` and `tests` as they are (only the plan gate, `feature-state.js approve` and the commit step write them),
     and keeping every `ci-owed:` and `self-check-created:` line. -->

## Red evidence

- [test name] | AC1 | [verbatim failure line from the test runner] | shape: assertion

## Red files

<!-- The red set (the tests and any stub the tests builder wrote), saved at the red step: one path per
     line. A resume at `code` restores nothing listed here. -->

- [path/to/test-or-stub-file]

## Interface files

<!-- The files the approved Interface edit wrote, saved at the interface step: one path per line. A
     restore never puts these back to the old text. -->

- <path>

## Interface gaps

<!-- A builder's report that it needed another module's insides, one line each, appended by the session;
     `| #<id>` is added once the gap is registered as a tracker item. -->

- <module>: <gap> | #<id>
