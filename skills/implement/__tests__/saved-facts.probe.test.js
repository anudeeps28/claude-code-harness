'use strict';
// Doc-consistency probe for "save tests passed, coverage and panel status" (D17.2, D17.3, D17.5): what
// /implement's SKILL.md says about the sixth plan check, the saved test counts and the panel status line.
// What the planner's own file says is asserted in agents/__tests__/agent-text-coverage.test.js.
// Each check is tested twice: against planted text saying the opposite (rejected), then against the real file.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => s.replace(/\s+/g, ' ');

function section(content, heading) {
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  if (start === -1) return '';
  const level = heading.match(/^#+/)[0].length;
  let inFence = false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('```')) inFence = !inFence;
    else if (!inFence) {
      const h = lines[i].match(/^(#+) /);
      if (h && h[1].length <= level) { end = i; break; }
    }
  }
  return lines.slice(start, end).join('\n');
}

const fences = (t) => [...t.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
const runsPlanCoverage = (t) => fences(t).some((b) => /source-lines\.js" plan-coverage /.test(b));

const PHASE_1C = section(SKILL, '### Phase 1c');
const FEATURE_PLAN = section(SKILL, '### Plan the Feature');
const FEATURE_STEP_5 = (FEATURE_PLAN.match(/\n5\. \*\*Check the plan[\s\S]*?(?=\n6\. )/) || [''])[0];
const LOOP = section(SKILL, '## The story loop');
const COMMIT_STEP = (LOOP.match(/\n7\. \*\*Commit\.[\s\S]*?(?=\n8\. |\n## |$)/) || [''])[0];
const PANEL = section(SKILL, '### The Feature panel');
const PANEL_STEP_4 = (PANEL.match(/\n4\. \*\*Save the reports[\s\S]*?(?=\n5\. )/) || [''])[0];

test('PlanCheck_RunsBeforeGate (AC1)', () => {
  const planted = '```bash\nnode "<skill-dir>/bin/proof-check.js" plan.md\n```\nThe coverage table is never checked by a script.';
  assert.ok(!runsPlanCoverage(planted), 'planted text without the command must be rejected');
  assert.ok(PHASE_1C.length > 500, 'companion: Phase 1c was found');
  assert.ok(FEATURE_STEP_5.length > 200, 'companion: Feature step 5 was found');
  assert.ok(runsPlanCoverage(PHASE_1C), 'Phase 1c check block runs source-lines.js plan-coverage');
  assert.ok(runsPlanCoverage(FEATURE_STEP_5), 'Feature step 5 check block runs source-lines.js plan-coverage');
  assert.ok(/ticket\.md/.test(fences(FEATURE_STEP_5).find((b) => /plan-coverage/.test(b)) || ''), 'the Feature check names the tickets');
  // before the gate: the command comes before the gate's "Before I finalize this plan I need" in the file
  const gateAt = SKILL.indexOf('Before I finalize this plan I need');
  assert.ok(gateAt !== -1, 'companion: the gate text was found');
  assert.ok(SKILL.indexOf('plan-coverage') !== -1 && SKILL.indexOf('plan-coverage') < gateAt, 'plan-coverage is written before the gate');
  const phase1cAt = SKILL.indexOf(PHASE_1C);
  assert.ok(phase1cAt + PHASE_1C.indexOf('plan-coverage') < SKILL.indexOf('### The plan gate'), 'Phase 1c runs it before The plan gate');
});

test('CommitStep_SavesTestCounts (AC2)', () => {
  const planted = 'Step 7 commits the story. The test counts are not saved anywhere.';
  assert.ok(!/feature-state\.js" set --feature <fid> --story <sid> tests=/.test(planted), 'planted text must be rejected');
  assert.ok(COMMIT_STEP.length > 300, 'companion: the commit step was found');
  assert.ok(/feature-state\.js" set --feature <fid> --story <sid> tests=<passed>\/<passed\+failed>/.test(COMMIT_STEP),
    'the commit step does not run feature-state.js set --feature <fid> --story <sid> tests=<passed>/<passed+failed>');
});

test('PanelStep_WritesStatus (AC3)', () => {
  const planted = 'Save the reports to tasks/features/<fid>/review/ and print one event line each.';
  assert.ok(!/panel-status\.js/.test(planted), 'planted text must be rejected');
  assert.ok(PANEL_STEP_4.length > 100, 'companion: panel step 4 was found');
  assert.ok(/panel-status\.js" --feature <fid> <check> <findings> <result>/.test(PANEL_STEP_4),
    'panel step 4 does not run panel-status.js --feature <fid> <check> <findings> <result>');
  assert.ok(/failed/.test(flat(PANEL_STEP_4.slice(PANEL_STEP_4.indexOf('panel-status.js')))), 'a check that did not report is saved as failed');
});

test('CommitStep_StandaloneSavesTestsLine (AC2)', () => {
  const planted = 'Step 7 commits the story. A standalone run saves nothing about its tests.';
  assert.ok(!/standalone run, a `tests: <passed>\/<passed\+failed>` line in `executor-state\.md`/.test(flat(planted)), 'planted text must be rejected');
  assert.ok(COMMIT_STEP.length > 300, 'companion: the commit step was found');
  assert.ok(/standalone run, a `tests: <passed>\/<passed\+failed>` line in `executor-state\.md`/.test(flat(COMMIT_STEP)),
    'the commit step does not name the standalone `tests: <passed>/<passed+failed>` line in executor-state.md');
});

test('StateHeader_KeepsTestsLineAcrossBoundaryWrites (AC2)', () => {
  const state = section(SKILL, '### Saved state and the progress line') || SKILL;
  const start = state.indexOf('**1. Saved state');
  assert.ok(start !== -1, 'companion: the saved-state paragraph was found');
  const para = state.slice(start, state.indexOf('\n## Red evidence', start));
  const [keepText, headerFormat] = [para.slice(0, para.indexOf('```')), para.slice(para.indexOf('```'))];
  assert.ok(!/tests:/.test('keep the `gate-shown:` and `plan-approved:` lines as they are'), 'planted text must be rejected');
  assert.ok(/`tests:`/.test(keepText), 'the lines kept across a boundary overwrite do not name the `tests:` line');
  assert.ok(/^tests: <passed>\/<passed\+failed>/m.test(headerFormat), 'the executor-state header format does not show the `tests: <passed>/<passed+failed>` line');
});
