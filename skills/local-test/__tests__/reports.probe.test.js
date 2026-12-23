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

// Story #6j2VR4rpGGvvPPgR: a suite this machine cannot run.
test('Reports_CommandSetButToolMissingIsDidNotRun (AC1, AC4)', () => {
  const reports = (t) => flat(t).split(/(?<=[.!?])\s+/).some((s) => /\bcommand\b[^.]*\bset\b[^.]*\btool\b[^.]*\bmissing\b[^.]*DID NOT RUN: <reason>/i.test(s));
  assert.ok(reports('A command that is set but whose tool is missing is `DID NOT RUN: <reason>`.'));
  assert.ok(!reports('A command that is set but whose tool is missing is SKIPPED.'), 'planted SKIPPED must be rejected');
  assert.ok(reports(BODY), '/local-test, below its Interface');

  const notSetUp = (t) => /no `?E2E command`?[^.]*(\.[^.]*)?report NOT SET UP\b/i.test(flat(t)) && /NOT SET UP \(fail\)/.test(t)
    && !/no `?(E2E )?command`?[^.]*DID NOT RUN/i.test(flat(t));
  assert.ok(notSetUp('With no `E2E command` report NOT SET UP. e2e gate: NOT SET UP (fail).'));
  assert.ok(!notSetUp('With no `E2E command` report DID NOT RUN. e2e gate: NOT SET UP (fail).'), 'planted missing command as did not run must be rejected');
  assert.ok(notSetUp(BODY), 'no command stays NOT SET UP (fail)');

  const startsNothing = (t) => /\bnever (starts? or installs?|installs? or starts?) anything\b|\bdo(es)? not (start or install|install or start) anything\b/i.test(flat(t));
  assert.ok(startsNothing('It reports and never starts or installs anything.'));
  assert.ok(!startsNothing('It installs the missing tool and runs the suite.'), 'planted install must be rejected');
  assert.ok(startsNothing(BODY), '/local-test reports, /implement fixes');
});

// The session records such a run with `suite-runs.js record --crashed`, so the report has to say it.
test('Reports_ACrashedSuiteIsFailAndItsLineSaysCrashed (AC5)', () => {
  const says = (t) => flat(t).split(/(?<=[.!?])\s+/).some((s) => /started and then crashed[^.]*\bis FAIL\b[^.]*\bits line says `crashed`/i.test(s));
  assert.ok(says('A suite that started and then crashed did run, is FAIL, and its line says `crashed`.'));
  assert.ok(!says('A suite that started and then crashed did run, and is FAIL.'), 'planted unmarked FAIL must be rejected');
  assert.ok(!says('A suite that started and then crashed is DID NOT RUN, and its line says `crashed`.'), 'planted did not run must be rejected');
  assert.ok(says(BODY), '/local-test, below its Interface');
});

test('Reports_AMissingUnitOrIntegrationCommandIsSaidAndNotRed (AC4)', () => {
  const rule = (t) => t.split('\n').find((l) => /missing unit or integration command/i.test(l)) || '';
  const said = (t) => /reported as COMMAND NOT DECLARED\b/.test(rule(t)) && /never (a )?PASS\b[^.]*never a skip/i.test(rule(t))
    && /does not fail the level by itself/i.test(rule(t)) && /only a missing e2e command is NOT SET UP/i.test(rule(t));
  const good = '- A missing unit or integration command is reported as COMMAND NOT DECLARED, never PASS and never a skip, and does not fail the level by itself. Only a missing e2e command is NOT SET UP.';
  assert.ok(said(good));
  assert.ok(!said('- A missing unit or integration command is NOT SET UP, which is a fail.'), 'planted fail must be rejected');
  assert.ok(said(BODY), '/local-test, Hard rules');

  const rows = (t) => ['Unit Tests', 'Integration Tests'].every((step) => {
    const row = (t.match(new RegExp(`^\\| ${step} \\|.*$`, 'm')) || [''])[0];
    return /COMMAND NOT DECLARED/.test(row) && !/NOT SET UP/.test(row);
  }) && /^\| e2e gate \|.*NOT SET UP.*\|$/m.test(t);
  assert.ok(!rows('| Unit Tests | NOT SET UP |\n| Integration Tests | NOT SET UP |\n| e2e gate | NOT SET UP |'), 'planted NOT SET UP rows must be rejected');
  assert.ok(rows(BODY), 'the results table');
});

test('Reports_IntegrationThatCannotRunIsNeverSkipped (AC1)', () => {
  const fallback = (t) => /falls? ?(ing )?back to Level 1[^\n]*DID NOT RUN: <reason>|DID NOT RUN: <reason>[^\n]*falls? ?(ing )?back to Level 1/i.test(t);
  const row = (t) => {
    const found = (t.match(/^\| Integration Tests \|.*$/m) || [''])[0];
    // The status word SKIPPED, not the count of skipped tests.
    return /DID NOT RUN: <reason>/.test(found) && !/\bSKIPPED\b/.test(found) && !/why skipped/i.test(found);
  };
  assert.ok(fallback('If Docker is not running, fall back to Level 1 and report the integration suite as DID NOT RUN: <reason>.'));
  assert.ok(!fallback('If Docker is not running, fall back to Level 1.'), 'planted silent fallback must be rejected');
  assert.ok(row('| Integration Tests | PASS/FAIL/DID NOT RUN: <reason> | counts |'));
  assert.ok(!row('| Integration Tests | PASS/FAIL/SKIPPED | DID NOT RUN: <reason> |'), 'planted SKIPPED row must be rejected');
  assert.ok(fallback(BODY), 'the Docker fallback');
  assert.ok(row(BODY), 'the results table');
});
