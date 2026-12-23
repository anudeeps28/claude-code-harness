---
name: local-test
description: Run local build, tests, integration testing, and the feature's e2e goal gate. Stack-agnostic — reads commands from tasks/lessons.md (enterprise) or tasks/notes.md (solo). Use before committing, after code changes, or when another skill asks you to verify. Usage: /local-test [1|2|3|e2e]
argument-hint: Level (1=build+unit, 2=build+unit+integration, 3=Level2+dev server for manual testing, e2e=run the story's e2e goal gate). Default=2
---

## Interface

**Inputs:** `/local-test [1|2|3|e2e]` (level 1 = build and unit tests, 2 = plus integration, 3 = plus a dev server for manual testing, `e2e` = the story's e2e goal gate; default 2). Reads `tasks/lessons.md` (or `tasks/notes.md` in the solo pack) for the build, test and Observe commands; for `e2e` it reads `tasks/stories/<id>/brief.md` (the Goal) and the `## Goal` of `tasks/stories/<id>/plan.md` when it has one, or `tasks/features/<fid>/test-strategy.md`.
**Outputs:** no tasks/ files. A pass/fail report per level, or per acceptance criterion for the e2e gate, with each suite's and the gate command's duration in seconds (`COMMAND NOT DECLARED` for a unit or integration suite with no command, a fail whose line says `crashed` for a suite that started and then crashed, `NOT SET UP (fail)` when no E2E command is declared, `DID NOT RUN: <reason>` when the command is set but this machine lacks a tool it needs, `AWAITING HUMAN SIGN-OFF` for structured human acceptance). It reports back to its caller and never pauses for a human.
**Callable parts:** none (the files in `templates/` are samples for a project's own `tasks/lessons.md`, and only the sample `examples/tasks/lessons.md` names them).
**Never breaks:** it never modifies source code and never commits. It takes every command from `tasks/lessons.md` or `tasks/notes.md` and never guesses or hardcodes one. It never fixes a failure, only reports it to the caller. A missing e2e command is reported as NOT SET UP and counts as a fail, never as a pass or a skip. A suite this machine cannot run is reported as DID NOT RUN with the reason, never as a pass.

---

**Core Philosophy:** Verify locally at the right level — Level 1 for quick build checks, Level 2 for full integration, Level 3 when you need to manually interact with the running application.

**Triggers:** "run local tests", "verify build", "check everything works locally", "run the test suite", "local-test before committing", "verify before PR"

---

You verify locally at the requested level. If no level is given, default to **Level 2**. `e2e` is a distinct capability (not a numeric level) — the goal gate `/implement` runs before its PR.

**A suite this machine cannot run.** At every level and in the e2e gate, a command that is set but whose tool is missing on this machine (or a service it needs is not there) is reported as `DID NOT RUN: <reason>`, naming what is missing. A suite that started and then crashed did run, is FAIL with at least 1 failed, and its line says `crashed`. This skill reports and never starts or installs anything to get such a suite running (Level 2's own setup command aside); the caller does the fixing.

**First:** Read `YOUR_PROJECT_ROOT/tasks/lessons.md` to find the project's test configuration. If `lessons.md` does not exist, read `YOUR_PROJECT_ROOT/tasks/notes.md` instead — solo projects store the same test commands there under the "Test Commands" section. All commands come from one of these two files — nothing is hardcoded.

---

## What each level does

### Level 1 — Build + Unit Tests

Fast feedback. No external dependencies required.

1. **Build** — run the build command from `lessons.md`
2. **Unit tests** — run the unit test command from `lessons.md`
3. **Report** — pass/fail + test count

If the build fails, stop immediately — no point running tests.

### Level 2 — Build + Unit Tests + Integration Tests

Full verification. May require external dependencies (Docker, databases, emulators).

1. **Everything in Level 1**
2. **Pre-flight check** — if `lessons.md` defines Docker/emulator prerequisites, check they're running. If Docker is required but not running, fall back to Level 1 and report the integration suite as `DID NOT RUN: <reason>` (here `DID NOT RUN: Docker is not running`). Do NOT attempt to start Docker yourself.
3. **Start dependencies** — if `lessons.md` defines a setup command (docker compose, database migration, seed data), run it
4. **Integration tests** — run the integration test command from `lessons.md`
5. **Cleanup** — stop any dependencies started in step 3 (docker compose down, etc.)
6. **Report** — pass/fail at each stage

### Level 3 — Full Stack + Dev Server (for manual testing)

Everything in Level 2, plus a running application for manual interaction.

1. **Everything in Level 2** (but do NOT clean up dependencies — keep them running)
2. **Start dev server** — run the dev server command from `lessons.md`
3. **Print the URL** — tell YOUR_NAME the localhost URL to open in a browser
4. **Stay running** — does NOT auto-stop. YOUR_NAME closes it when done.

### e2e — Run the story's e2e goal gate

The end-to-end gate for the current feature — the terminal check `/implement` runs before its PR. Unlike Levels 1-3 (which are fixed build/test stages), the e2e gate is **per-feature**: its modality and concrete command were chosen during planning and recorded in the Goal ("Goal" + "Concrete gate" + observability): for a standalone story in `tasks/stories/<id>/brief.md` under its "Goal" heading, for a Feature in `tasks/features/<fid>/test-strategy.md`.

1. **Read the gate.** For a story id, read `tasks/stories/<id>/brief.md` and take its **Goal** heading (chosen e2e modality, **Concrete gate**, observability). Also read the `## Goal` of `tasks/stories/<id>/plan.md` when it has one: a single story's proposed journeys sit there, and they are part of the gate. For a Feature id, read `tasks/features/<fid>/test-strategy.md` for the same. If no id was passed, ask which story's or Feature's gate to run.
2. **Find the gate command.** The actual command is the **`E2E command`** entry in the **Observe** section of `tasks/lessons.md` / `tasks/notes.md` (an older "E2E gate" entry elsewhere in the file still counts) — **never hardcode it here**. Different modalities run differently:
   - **Automated test / integration:** the e2e/acceptance test command from the lessons file.
   - **UI automation:** the UI e2e command (e.g. the project's browser-driver suite).
   - **Domain-specific graded eval:** the project's eval runner (defined in the project's own skills/docs, not here).
   - **Structured human acceptance** (no machine oracle): there is no command to run — instead surface the ACTUAL behavior using each criterion's **Seen by** line (API response, log, screenshot, read-only query; never a raw prod DB read) and report it for a human sign-off. Show the **shape** of the evidence only — status codes, row counts, ids, field names — never row contents or response bodies, which on regulated projects can hold PHI/PII. Do NOT declare PASS yourself.
3. **Run it and report** PASS/FAIL against each acceptance criterion (the criteria ARE the gate), and the gate command's duration in seconds (wall clock). For the human-acceptance case, report "AWAITING HUMAN SIGN-OFF" with the evidence shown, and wait: it never becomes PASS without the sign-off.
4. **Never fix on failure** — report the failure back to the caller (the caller owns the diagnostic re-approach).

**No command, no Demo: NOT SET UP.** If no `E2E command` is declared and the modality is not structured human acceptance, report **NOT SET UP** — never anything that reads as a pass or a skip. It counts as a **fail**: nobody has seen the Demo happen, so the item is not done. Name what is needed:

```
e2e gate: NOT SET UP (fail) — Observe → E2E command is not set in tasks/lessons.md.
Add it there (or plan a "Build the probe: E2E command" task), then run /local-test e2e again.
```

Do not invent a command. The one escape hatch is unchanged: a change with zero runtime behaviour (docs, comments, a pure rename) can have its gate waived with "skip gate — no runtime impact" at goal definition, and that is logged — the gate is then never run, so it never reaches this step.

---

## Test lock (under `verify-lock: global`)

When the caller's brief gives a `Test lock:` prefix, run every build, test and E2E command, at every level
and in the e2e gate, with it in front (`<prefix> <command>`). A lock wait over 60 minutes (exit 3) is
reported as a failed step naming the lock's owner. A compound command (`a && b`) is not wrapped by it: wrap
each command on its own. Never wrap a long-running start command (the app's "Start the app", the Level 3
dev server): it would hold the lock for the server's life and every later command, yours included, would
wait on it. Start it outside the lock and wrap each build, test and E2E command that uses it. With no
prefix given, run the commands as they are.

---

## How to run

Read the commands from `tasks/lessons.md` under the "Test Commands" section. Execute them in order for the requested level.

**If `lessons.md` has a project-specific test script** (e.g., a PowerShell script, shell script, or Makefile target), run that instead:

```bash
# Example: project has a custom test script
cd YOUR_PROJECT_ROOT && <custom-test-script> <level>
```

**If no custom script exists**, run the commands from `lessons.md` directly:

```bash
# Level 1
cd YOUR_PROJECT_ROOT && <build command>
cd YOUR_PROJECT_ROOT && <unit test command>

# Level 2 (additional)
cd YOUR_PROJECT_ROOT && <setup command>  # if defined (e.g., docker compose up -d)
cd YOUR_PROJECT_ROOT && <integration test command>
cd YOUR_PROJECT_ROOT && <cleanup command>  # if defined (e.g., docker compose down)

# Level 3 (additional)
cd YOUR_PROJECT_ROOT && <dev server command>  # stays running
```

---

## Interpreting results

Report results as a summary table, with each suite's duration in seconds (wall clock) in its row's Details:

| Step | Status | Details |
|------|--------|---------|
| Build | PASS/FAIL | [error count if failed] |
| Unit Tests | PASS/FAIL/COMMAND NOT DECLARED/DID NOT RUN: <reason> | [N passed, M failed, K skipped, seconds] |
| Integration Tests | PASS/FAIL/COMMAND NOT DECLARED/DID NOT RUN: <reason> | [N passed, M failed, K skipped, seconds] |
| e2e gate | PASS/FAIL/NOT SET UP/DID NOT RUN: <reason>/AWAITING HUMAN SIGN-OFF | [per criterion, seconds; NOT SET UP is a fail] |

If any step fails:
1. Show the exact error output to YOUR_NAME
2. Do NOT retry automatically — this is a verification step, not a fix-it step
3. If called from another skill (`/implement`), report the failure back to that skill

---

## Autonomous mode (inherited — no-op)

`/local-test` has **no human checkpoints** — it verifies and always reports its result back to the
caller, never pausing for a human. So an inherited autonomous run (per `rules/autonomous-mode.md`)
passes through unchanged: there is nothing to self-answer here. It needs no `--autonomous` flag and no
autonomous-specific behavior. This is documented as a no-op so it is explicit that propagation reached
this skill and there was nothing to change.

---

## Hard rules

- Never modify source code — this skill only tests, never fixes
- Never commit anything
- Always clean up dependencies on exit (even on failure) — don't leave Docker containers or background processes running
- If Docker/emulators are not available at Level 2+, fall back to Level 1 and report what did not run, with the reason
- All commands come from `tasks/lessons.md` (enterprise) or `tasks/notes.md` (solo) — never guess or hardcode test commands
- A missing unit or integration command (neither file defines it) is reported as COMMAND NOT DECLARED, never PASS and never a skip, and does not fail the level by itself. Only a missing e2e command is NOT SET UP, which is a fail, and a Demo is never skipped

---

## Stack-specific examples

The following are examples of what `tasks/lessons.md` might define. See the "Test Commands" section of the lessons template for the full format.

**.NET:**
```
Build: dotnet build MySolution.sln
Unit tests: dotnet test MySolution.sln --filter "Category!=Integration"
Integration tests: dotnet test MySolution.sln --filter "Category=Integration"
Setup: docker compose -f docker-compose.yml up -d
Cleanup: docker compose -f docker-compose.yml down
Dev server: dotnet run --project src/MyApi/MyApi.csproj --urls http://localhost:5000
```

**Node.js:**
```
Build: npm run build
Unit tests: npm test
Integration tests: npm run test:integration
Setup: docker compose up -d
Cleanup: docker compose down
Dev server: npm run dev
```

**Python:**
```
Build: python -m py_compile src/**/*.py
Unit tests: pytest tests/unit/
Integration tests: pytest tests/integration/
Setup: docker compose up -d && python scripts/seed_db.py
Cleanup: docker compose down
Dev server: uvicorn main:app --reload --port 8000
```

**Go:**
```
Build: go build ./...
Unit tests: go test ./... -short
Integration tests: go test ./... -run Integration
Setup: docker compose up -d
Cleanup: docker compose down
Dev server: go run ./cmd/server/main.go
```
