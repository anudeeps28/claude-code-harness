'use strict';
// What /local-test reports and reads (story #6j2VR38QPm6PH6GR). Every check reads the skill below its
// approved `## Interface` block and is tried on planted opposite text.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const BODY = SKILL.slice(SKILL.indexOf('You verify locally at the requested level'));
const flat = (t) => String(t).replace(/\*\*/g, '').replace(/\s+/g, ' ');

test('Reports_EachSuitesDurationInSeconds (AC3)', () => {
  const reports = (t) => /\bsuite\b[^.|]*\bduration\b[^.|]*\bseconds\b|\bduration\b[^.|]*\bseconds\b[^.|]*\bsuite\b/i.test(flat(t));
  assert.ok(reports("Report each suite's duration in seconds."));
  assert.ok(!reports("Report each suite's result."), 'planted text with no duration must be rejected');
  assert.ok(reports(BODY), '/local-test, below its Interface');
  // The e2e gate runs on its own, so its own steps ask for the duration too.
  const e2e = (BODY.match(/^### e2e\b[\s\S]*?(?=^## )/m) || [''])[0];
  assert.match(flat(e2e), /gate command's duration in seconds/i, '/local-test e2e, Run it and report');
  assert.match(BODY, /^\| e2e gate \|.*\bseconds\b.*\|$/m, 'the e2e row of the report table');
});

test('Reports_E2eGateAlsoReadsASingleStorysPlanGoal (carry-in 3)', () => {
  const reads = (t) => /tasks\/stories\/<id>\/plan\.md[^.]*`## Goal`|`## Goal`[^.]*tasks\/stories\/<id>\/plan\.md/.test(flat(t));
  assert.ok(reads('Read the Goal from `tasks/stories/<id>/brief.md`, or the `## Goal` of `tasks/stories/<id>/plan.md`.'));
  assert.ok(!reads('Read the Goal from `tasks/stories/<id>/brief.md` only.'), 'planted brief-only text must be rejected');
  const e2e = (BODY.match(/^### e2e\b[\s\S]*?(?=^## )/m) || [''])[0];
  assert.ok(e2e, 'the e2e section must be found');
  assert.ok(reads(e2e), '/local-test e2e reads a single story\'s plan.md `## Goal` too');
});
