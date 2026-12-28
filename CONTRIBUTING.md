# Contributing to claude-code-harness

Thanks for your interest in contributing! This guide explains how to add skills, agents, hooks, or tracker adapters.

---

## Quick start

1. Fork this repo
2. Create a branch: `git checkout -b feature/my-skill`
3. Make your changes (see sections below)
4. Test by installing locally: `bash install/install.sh`
5. Open a PR with a clear description of what you added

---

## Adding a new skill

1. Create a folder: `skills/your-skill/`
2. Create `skills/your-skill/SKILL.md` with this frontmatter:

```yaml
---
name: your-skill
description: Short description (under 250 chars) — what it does and when to use it
argument-hint: Optional example arguments
---

## Interface

**Inputs:** the usage `/your-skill <args>` and the files it reads
**Outputs:** the `tasks/` files it writes, or "no tasks/ files"; its report
**Callable parts:** every `bin/`, `reference/` or `templates/` file other modules name, or "none"
**Never breaks:** the promises it always keeps (cite the ADR when a promise came from one)

Your skill instructions here...
```

3. Put the four-part `## Interface` block (`**Inputs:**`, `**Outputs:**`, `**Callable parts:**`, `**Never breaks:**`, none empty) right after the frontmatter, as above. It is the module's contract; see `rules/modules.md`.
4. Add supporting files in the same folder if needed, and only in the folders a skill may have: scripts in `bin/`, reference docs in `reference/`, files it copies or fills in in `templates/`, and tests in `__tests__/` (the shape check fails on anything else). A file another module points at must be listed in Callable parts.
5. Add a `/your-skill` row to the Architecture map in `CONTEXT.md` (the first table; its Kind is `skill` and its Interface link is `skills/your-skill/SKILL.md#interface`)
6. Add your skill to the table in `README.md`
7. Run `npm --prefix worker install` and `npm --prefix desktop install` once, then `npm test` (it also runs the desktop app's and the worker's tests): the boundary checks name any missing block part, map row or Callable parts entry. The desktop app's tests need Node `^22.22.2`, `^24.15.0` or 26 and newer (only for working on this repo; installing the harness still needs only Node 20 or newer)

### Cross-phase task file convention

Every skill — including DECIDE and DEFINE phase skills (not just BUILD skills) — must write to task files so that state is recoverable across sessions:

**On start:** append an in-progress entry to `todo.md`:
```
- [PHASE] /skill-name — <one-line topic> — started YYYY-MM-DD
```
Where PHASE is DECIDE, DEFINE, BUILD, SHIP, or LEARN.

**On completion:** find the in-progress entry and mark it done:
```
- ✅ [PHASE] /skill-name — <topic> — <one-line outcome summary> — output: <path or "no file">
```

**If a blocker is surfaced:** write to `flags-and-notes.md` under "Active Blockers" with the skill name prefix:
```
- [SKILL-NAME] <blocker description> — <what's needed to unblock>
```

**If a major artifact is produced** (Decision Brief, PRD, Architecture doc): log it in `flags-and-notes.md` under "Important Notes" or "Decisions":
```
- [SKILL-NAME] <artifact title> — <date> — output: <path> — Status: <Draft/Accepted>
```

**Downstream integration:** if your skill produces artifacts that BUILD phase agents should read (e.g., decision briefs, research docs), document which agent reads them and where it looks. Currently:
- `tasks/stories/<id>/decision-brief.md` → read by `story-understand-agent` (brief section 8) and `implement-planner-agent` (dealbreaker warning)
- `decision-brief.md` (repo root) → read by `implement-planner-agent` (fallback location for solo pack)
- `tasks/stories/<id>/research.md` → read by `story-understand-agent` (step 5) and `implement-planner-agent` (step 3b) for external API/integration context
- `research.md` (repo root) → fallback location for solo pack, read by both agents

### Gate taxonomy

Every checkpoint in a skill should be one of these 4 types:

| Type | Purpose | Behavior | Example |
|---|---|---|---|
| **Pre-flight** | Validate preconditions before starting | Block entry if unmet | Decision Brief input gate (refuse without strategy doc + research) |
| **Revision** | Evaluate output quality, loop back with feedback | Bounded by iteration cap + stall detection | Plan-checker loop (max 3 iterations, escalate if stalling) |
| **Escalation** | Surface unresolvable issues to the developer | Present options, wait for human decision | 3-attempt rule (stop retrying, invoke /debug) |
| **Abort** | Terminate to prevent damage | Preserve state, stop immediately | safety-check.js (block destructive git commands) |

**Selection heuristic:** Start with pre-flight. After work is produced → revision. Can't resolve → escalate. Dangerous to continue → abort.

When adding gates to a new skill, classify each one in your SKILL.md so reviewers can verify the behavior matches the type.

### Skill guidelines

- Use `YOUR_NAME`, `YOUR_PROJECT_ROOT`, `YOUR_ORG` placeholders — never hardcode names or paths
- Include a `**Triggers:**` line listing natural language phrases that should activate the skill
- Add human gates (STOP checkpoints) for any destructive or irreversible operations
- Reference `tasks/lessons.md` for project-specific conventions — don't hardcode stack-specific patterns
- Read test commands from the "Test Commands" section of `tasks/lessons.md` — never hardcode test runners like `dotnet test` or `npm test`
- If the skill spawns agents, list which agents and in what order
- If the skill produces code, it must gate progress on the story's test command, which includes tests — not just builds

---

## Adding a new agent

1. Create `agents/your-agent.md` with this frontmatter:

```yaml
---
name: your-agent
description: What this agent does (shown in agent catalog)
tools: Read, Glob, Grep, Bash
model: opus|sonnet|haiku
owner: your-skill|shared|person
---

## Interface

**Inputs:** what its brief must contain
**Outputs:** the report starts with the `STATUS:` line (`rules/agent-handoff.md`), then what it returns
**Callable parts:** none
**Never breaks:** the promises it always keeps

Your agent instructions here...
```

2. Set `owner:` in the frontmatter: the skill that uses it (an existing `skills/<name>/`), `shared` when more than one skill uses it, or `person` for an agent a person launches as a session. A skill uses only its own agents and shared ones.
3. Put the four-part `## Interface` block right after the frontmatter, as above. Its Outputs start with the `STATUS:` line, except for `owner: person`, which may say "none (person-launched)". A shared agent's Inputs name every skill that calls it. See `rules/modules.md`.
4. Add the agent to `CONTEXT.md`'s Architecture map: an agent owned by a skill goes in that skill's **Private agents** cell and has no row; a `shared` or `person` agent gets its own row (Kind `agent (shared)` or `agent (person)`, Interface link `agents/your-agent.md#interface`).
5. Add your agent to the table in `README.md`
6. Run `npm --prefix worker install` and `npm --prefix desktop install` once, then `npm test` (it also runs the desktop app's and the worker's tests): the boundary checks name a missing owner, block part or map entry. The desktop app's tests need Node `^22.22.2`, `^24.15.0` or 26 and newer (only for working on this repo; installing the harness still needs only Node 20 or newer)

### Agent guidelines

- **Model routing:** Use `opus` for thinking/planning/judging, `sonnet` for writing code, `haiku` for simple data gathering
- Use numbered steps (`## Step 1`, `## Step 2`, etc.)
- End with a structured output format so the orchestrating skill can parse results
- Include a `## Hard rules` section at the bottom
- Don't hardcode stack-specific conventions — reference `tasks/lessons.md`
- **Planning agents** (agents that produce plans): must output, per story, the acceptance criteria with their proofs, the tests to write first and the build and test commands, which must include running tests. Every story is test first; see `rules/test-philosophy.md`. Each story section also carries the four module lines (**Modules touched**, **Interface changes**, **New dependencies**, **Never-breaks at risk**; "none" written out), see `rules/modules.md`, "The plan names the modules".
- **Builder agents** (agents that write code): run the story's tests, not just a build, and never edit a test they were told to turn green

---

## Adding a new tracker adapter

1. Create a folder: `trackers/your-tracker/`
2. Implement the **13-script contract** (same interface as `ado/`, `github/`, `todoist/`, and `local/`) — see the "Script interface" table in `trackers/README.md` for signatures and output formats. PR-review-thread scripts live in `code-platform/`, not here.
3. Prove conformance: add your adapter to the loops in `trackers/__tests__/conformance.test.js` (CLI stub + fixtures + golden file, per `trackers/__tests__/README.md`) and get `npm run test:trackers` green
4. Update the installer (`install/install.sh`) to offer your tracker as an option
5. Name the new folder in the adapter-folder sentence of `trackers/README.md` Callable parts. The shape check fails on a top-level folder that the Interface block does not name.
6. Emit a `**Type:**` line from `get-issue.sh` carrying the tracker's own word for the item (`Bug`, `Story`, …), or `Unknown` where the tracker has nothing to report — `--tdd` and the always-test-first rule for bug fixes read it. See `trackers/README.md`.

---

## Changing test-first (`--tdd`) behaviour

Every story is test first, built by the story loop in `skills/implement/SKILL.md` (`--tdd` is kept and
changes nothing). The order lives entirely in instruction prose spread over several files: the skill,
the planner, `agents/story-builder.md`, `agents/suite-runner.md`, `rules/test-philosophy.md` and
`skills/implement/reference/test-rules.md`. Two files disagreeing does not throw — it makes Claude pick
one, and the loop works on some runs and not others. So:

1. **Change the probes first.** `skills/implement/__tests__/one-loop.probe.test.js` pins what the
   skill says about the loop's order and `tdd-mode.probe.test.js` what it says about the guarantees it
   keeps (a bug is test first, the red is recorded, a fix after the build is test first). What the
   agents say is pinned in `agents/__tests__/agent-text-one-loop.test.js` and
   `agent-text-tdd-mode.test.js`. Edit the one that pins the text you change, watch it fail, then
   change the files.
2. **Keep every file in step.** The probes and the agent-text tests list which ones.
3. **`bin/red-evidence.js` is the one mechanical check.** Its tests (`red-evidence.test.js`) prove it
   rejects a compile error and a test that never ran; run them when you touch the red-evidence format.
4. **Run the loop on a throwaway project before shipping.** Install the harness into one and run
   `/implement <bug> --standalone`. This costs real agent time, so it is a pre-ship step, not a
   per-commit one — but nothing else proves an agent reads the prose the way it was meant.

---

## Adding a new hook

1. Create your script in `hooks/`
2. Add the wiring to the settings.json template in `hooks/README.md`
3. Update the installer to include the hook in generated settings
4. Add your hook to the table in `README.md`
5. Name the script in the `## Interface` block of `hooks/README.md` (Callable parts). The shape check fails on a top-level file that the Interface block does not name.

---

## Security considerations

### Agents with `bypassPermissions`

Two agents run with `permissionMode: bypassPermissions`: `babysit-pr-fixer` and `sprint-plan-tracker-reader`. This means their tool calls execute without user approval prompts.

**Why:** These agents run inside `/babysit-pr` and `/sprint-plan` loops where the user has already approved the work at a gate checkpoint. Prompting for every Edit/Write/Bash call would make execution painfully slow.

**Risk:** A poorly written fix description could cause the agent to modify files outside the intended scope. The safety hook (`safety-check.js`) blocks destructive Bash commands and Writes that look like hardcoded secrets, but direct `Edit` calls are not intercepted by hooks.

**Guardrails:** The two agents are held differently.
- `babysit-pr-fixer` has explicit scope constraints in its instructions:
  - Only modify files listed in the task/fix input
  - Only run build/test commands (no arbitrary Bash)
  - No access outside the project root
  - No package installs, config changes, or infrastructure modifications
- `sprint-plan-tracker-reader` is limited by its instructions, not by its tools: it has `Bash` and `Read`
  (and `bypassPermissions`), so Bash could in principle edit; its instructions allow exactly **one** command, the read-only tracker script `get-sprint-issues.sh <sprint number>`,
  whose output it formats.

**When to use `bypassPermissions` on a new agent:**
- Only for agents that run inside a human-gated workflow (the user approved a plan before the agent executes)
- Only for agents with tightly scoped `<action>` inputs — not open-ended instructions
- Always add a "Security note" section to the agent documenting the constraints
- Never use it on agents that receive raw user input without prior validation

---

## Cutting a release

Maintainers only. See [RELEASING.md](RELEASING.md) for which number to bump and the four-step procedure. Short version: releases get their own branch and PR, `VERSION`, `package.json`, and the git tag must all agree, and the changelog's `[Unreleased]` section is frozen into the new version heading before the bump. A pre-commit hook enforces the first two.

---

## Code of conduct

Be kind, be constructive, be specific in your feedback. We're all here to build better tools.

---

## Questions?

Open an issue, or reach out on X: [@anudeep_2806](https://x.com/anudeep_2806).
