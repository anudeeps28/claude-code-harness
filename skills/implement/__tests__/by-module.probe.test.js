'use strict';
// Doc-consistency probe for "the planner writes the four module lines" (story #6j2mgpMp6mV4vcRR): what
// /implement's SKILL.md says about running module-lines.js with the plan checks and showing its lines at
// the plan gate. What the planner's own file says is asserted in agents/__tests__/agent-text-by-module.test.js.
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

// The fenced bash blocks of a text.
const fences = (t) => [...t.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
const runsCheck = (t) => fences(t).some((b) => /bin\/module-lines\.js" check/.test(b));

const PHASE_1C = section(SKILL, '### Phase 1c');
const FEATURE_PLAN = section(SKILL, '### Plan the Feature');
const GATE = section(SKILL, '### The plan gate');
const FEATURE_STEP_5 = (FEATURE_PLAN.match(/\n5\. \*\*Check the plan[\s\S]*?(?=\n6\. )/) || [''])[0];
const FEATURE_STEP_6 = (FEATURE_PLAN.match(/\n6\. \*\*The one stop[\s\S]*?(?=\n7\. |$)/) || [''])[0];

const gateShows = (t) => /module lines/i.test(t) && /\bask:/.test(t) && /\bsplit:/.test(t)
  && /own item|each[^.]{0,80}item/i.test(flat(t));

test('the plan checks run module-lines.js before the gate, standalone and Feature (AC1, AC13)', () => {
  const planted = '```bash\nnode "<skill-dir>/bin/proof-check.js" plan.md\n```\nThe module lines are never checked by a script.';
  assert.ok(!runsCheck(planted), 'planted text without the command must be rejected');
  assert.ok(PHASE_1C.length > 500, 'companion: Phase 1c was found');
  assert.ok(FEATURE_STEP_5.length > 200, 'companion: Feature step 5 was found');
  assert.ok(runsCheck(PHASE_1C), 'Phase 1c check block runs module-lines.js check');
  assert.ok(runsCheck(FEATURE_STEP_5), 'Feature step 5 check block runs module-lines.js check');
  assert.ok(/five plan checks/i.test(flat(PHASE_1C)), 'Phase 1c says "five plan checks"');
  assert.ok(!/\bfour (plan )?checks\b/i.test(flat(PHASE_1C)), 'Phase 1c no longer says four checks');
  assert.ok(/module-lines\.js[^.]{0,200}stories\.json/.test(flat(FEATURE_STEP_5)),
    'Feature step 5 says module-lines.js runs once per story in stories.json');
});

test('the plan gate shows each ask: and split: line as its own item (AC7, AC8)', () => {
  const planted = 'Show the plan. The module lines are computed by the check and not shown.';
  assert.ok(!gateShows(planted), 'planted text that drops the lines must be rejected');
  assert.ok(GATE.length > 300, 'companion: the plan gate was found');
  assert.ok(FEATURE_STEP_6.length > 200, 'companion: Feature step 6 was found');
  assert.ok(gateShows(GATE), 'The plan gate names the module lines category with ask: and split: as items');
  assert.ok(gateShows(FEATURE_STEP_6), 'Feature step 6 names the module lines category with ask: and split: as items');
  assert.ok(/Before I finalize this plan I need/.test(GATE), 'the items sit under the "Before I finalize" heading');
});

test('/implement Interface lists bin/module-lines.js (AC13)', () => {
  const block = (SKILL.match(/## Interface\n[\s\S]*?(?=\n## )/) || [''])[0];
  assert.ok(block.includes('**Callable parts:**'), 'companion: the Interface block was read');
  assert.ok(block.includes('`bin/proof-check.js`'), 'companion: the other Callable parts are there');
  assert.ok(block.includes('`bin/module-lines.js`'), 'Callable parts lists `bin/module-lines.js`');
});

test('/implement Hard rules name module-lines.js check (AC13)', () => {
  const rules = section(SKILL, '## Hard rules');
  assert.ok(rules.length > 300, 'companion: Hard rules were found');
  assert.ok(/module-lines\.js` ?check|module-lines\.js check/.test(rules), 'Hard rules name module-lines.js check');
});
