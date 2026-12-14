# Audit — rules/modules.md

## 2026-12-13 — resolution
L76 out of scope (owner-approved: design doc in docs/). L85, L86, L90 superseded by an owner-approved rule change (a module's own tests may test its insides). L117 fixed: babysit-pr-fixer and debug-agent read CONTEXT.md first (agents/__tests__/agent-text-by-module.test.js). Status: complete.

## 2026-12-13 — full audit (not interim), commit c03498f on main
Auditor: coverage-auditor-agent (opus), given the document and the code only. `npm test`: 1568 tests, 1565 pass, 0 fail, 3 skipped.

**Built: 114 · Partly: 5 · Missing: 0**

| Id | Mark | Evidence | What is missing |
|---|---|---|---|
| L76 | Partly | CONTEXT.md:10 map with Depends on, checked by boundaries-depends.test.js:34 | `docs/chief-operator-architecture.md` is a separate per-module doc (a Draft design doc for the chief-operator agent); nothing checks for such docs. A person decides whether it counts. |
| L85 | Partly | check 5 limits cross-module reads (boundaries-tests.test.js:68) | Own-module tests import private insides: install/__tests__/source.test.js:15 (../lib/source.js), install/__tests__/substitute.test.js:446 (../lib/updater.js) while install/README.md:11 calls lib/ private; hooks/__tests__/project-state.test.js:16 (../lib/project-state.js, not in hooks/README.md). |
| L86 | Partly | as L85 | as L85 |
| L90 | Partly | many tests use scripts and listed exports (e.g. hooks/__tests__/frontmatter.test.js:3) | the same private imports as L85; the current rule text also lets a test read "that module's own files", which pulls against this line. |
| L117 | Partly | story-builder.md:40-43, implement-planner-agent.md:94, story-reviewer.md:32, architect-reviewer-agent.md:48, story-pr-agent.md:69, evaluator-agent.md:234 read the map | agents/babysit-pr-fixer.md edits code but never reads CONTEXT.md; agents/debug-agent.md does not read it either. |

Every other line (114) is Built, with file:line evidence in the auditor's report: checks 1–7 in scripts/__tests__/boundaries-*.test.js and scripts/lib/*, the Interface blocks, owners, CONTEXT.md map, ADR Modules: lines, and the /implement wiring (implement-planner-agent.md Step 2b, skills/implement/bin/module-lines.js, SKILL.md interface-first step, story-builder brief, story-pr-agent freshness step, evaluator Step 5.7, architect-reviewer locality question). Minor notes on Built lines: L79 same-commit rule is enforced only on the /implement path, not for hand-made commits; L153 suite-runner gets no map (it only runs commands); L215 the one-line pattern lives only in rules/modules.md.
