'use strict';
// The agents' own text for story #6j2VR4rpGGvvPPgR (say "did not run", never "passed"). What /implement and
// rules/ say is in skills/implement/__tests__/did-not-run.probe.test.js. Every check reads an agent BELOW its
// approved `## Interface` block, so the block alone cannot satisfy it, and each is tried on planted opposite text.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, flatPlain, interfaceBlockOf, suiteRunningAgents, allAgentTexts } = require('./helpers.js');

const bodyOf = (name) => {
  const text = readAgent(`${name}.md`);
  return text.replace(interfaceBlockOf(text), '');
};
const sentences = (t) => flatPlain(t).split(/(?<=[.!?])\s+/);

// These run commands but never a whole suite.
const NO_WHOLE_SUITE = ['story-builder', 'debug-agent', 'architect-reviewer-agent'];

test('Agents_DidNotRunCarriesTheReason (AC1)', () => {
  const carries = (t) => /did not run: <reason>/.test(flatPlain(t));
  const otherWords = (t) => /N\/A\s*[—–-]\s*(integration )?tests require|\b(suite|tests)\b[^.|]{0,40}\b(is|are|as) (N\/A|skipped)\b/i.test(flatPlain(t));
  const good = (t) => carries(t) && !otherWords(t);
  assert.ok(good('A suite this machine cannot run is `did not run: <reason>`.'));
  for (const bad of [
    'A suite this machine cannot run is `did not run`.',
    'A suite this machine cannot run is N/A.',
    'A suite this machine cannot run is `did not run: <reason>`. Otherwise "N/A — integration tests require deployed env".',
    'A suite this machine cannot run is `did not run: <reason>`; the integration tests are skipped.',
  ]) assert.ok(!good(bad), `planted text must be rejected: ${bad}`);

  const running = suiteRunningAgents(allAgentTexts()).filter((n) => !NO_WHOLE_SUITE.includes(n));
  for (const n of ['suite-runner', 'prover', 'acceptance-test-agent', 'evaluator-agent']) assert.ok(running.includes(n), `the scan must reach ${n}`);
  assert.deepStrictEqual([...running, 'story-pr-agent'].filter((n) => !good(bodyOf(n))), [], 'agents that report a suite and not `did not run: <reason>`');
});

test('Agents_NoGateOrCriterionPassesOnASuiteThatDidNotRun (AC4)', () => {
  const never = (t) => sentences(t).some((s) => /did not run/.test(s) && /\bnever\b[^.]*\b(met|pass|passes|passed)\b/i.test(s));
  assert.ok(never('A criterion whose only proof did not run is `needs-person`, never `met`.'));
  assert.ok(never('A hard gate never passes on a suite that did not run.'));
  assert.ok(!never('A hard gate passes on a suite that did not run.'), 'planted text must be rejected');
  assert.deepStrictEqual(['prover', 'acceptance-test-agent', 'evaluator-agent'].filter((n) => !never(bodyOf(n))), []);
});

test('SuiteRunner_ListsTestsSkippedHere (AC1)', () => {
  const lists = (t) => /skipped because of (the operating system|this machine)[^]*?did not run: <test>: <reason>|did not run: <test>: <reason>[^]*?skipped because of (the operating system|this machine)/i.test(flatPlain(t));
  const counted = (t) => sentences(t).some((s) => /on purpose\b[^.]*\bonly counted\b/i.test(s));
  const good = 'A test skipped because of the operating system or a missing tool is listed as `did not run: <test>: <reason>`; one skipped on purpose is only counted.';
  assert.ok(lists(good) && counted(good));
  assert.ok(!lists('A test skipped because of this machine is only counted.'), 'planted unlisted skip must be rejected');
  assert.ok(!counted('One skipped on purpose is listed too.'), 'planted listing of a deliberate skip must be rejected');
  const body = bodyOf('suite-runner');
  assert.ok(lists(body), 'agents/suite-runner.md lists each test skipped here');
  assert.ok(counted(body), 'agents/suite-runner.md only counts a deliberate skip');
});

test('SuiteRunner_CrashedAfterStartIsRed (AC5)', () => {
  const red = (t) => sentences(t).some((s) => /started[^.;]*\bcrash\w*[^.;,:]*\b(is red|is a failure|did run)\b/i.test(s));
  assert.ok(red('A suite that started and then crashed did run, and is red.'));
  assert.ok(!red('A suite that started and then crashed is `did not run: <reason>`.'), 'planted crash as did not run must be rejected');
  assert.ok(!red('A suite that never started is `did not run: <reason>`.'), 'a suite that never started says nothing about a crash');
  assert.ok(red(bodyOf('suite-runner')), 'agents/suite-runner.md, below its Interface');
});

test('SuiteRunner_ReportsACrashAsAFailure (AC5)', () => {
  const counted = (t) => sentences(t).some((s) => /crashed after it started[^.]*\bat least 1 failed\b/i.test(s));
  assert.ok(counted('A suite that crashed after it started is reported with at least 1 failed.'));
  assert.ok(!counted('A suite that crashed after it started is reported with 0 failed.'), 'planted zero must be rejected');
  const report = bodyOf('suite-runner').split(/^## Your report$/m)[1] || '';
  assert.ok(counted(report), 'agents/suite-runner.md, "Your report"');
});

// The session records such a run with `suite-runs.js record --crashed`, so every report of a whole suite says it.
test('SuiteReporters_ACrashedSuitesLineSaysCrashed (AC5)', () => {
  const says = (t) => sentences(t).some((s) => /crashed after it started[^.]*\bat least 1 failed\b[^.]*\bline says `?crashed\b/i.test(s));
  assert.ok(says('A suite that crashed after it started is counted with at least 1 failed, and its line says `crashed`.'));
  assert.ok(!says('A suite that crashed after it started is counted with at least 1 failed.'), 'planted unmarked crash must be rejected');
  assert.ok(!says('A suite that crashed after it started is `did not run: <reason>`, and its line says `crashed`.'), 'planted did not run must be rejected');
  const reportOf = {
    'suite-runner': /^## Your report$/m,
    prover: /^## Your report$/m,
    'acceptance-test-agent': /^## Step 7\b.*$/m,
    'evaluator-agent': /^## Step 6\b.*$/m,
  };
  const silent = Object.entries(reportOf)
    .filter(([name, heading]) => !says((bodyOf(name).split(heading)[1] || '').split(/^## /m)[0]))
    .map(([name]) => name);
  assert.deepStrictEqual(silent, [], 'agents whose report format does not say a crash');
});

test('AcceptanceAgent_SignOffCoversAProofThatDidNotRun (AC4)', () => {
  const covers = (t) => /^- \*\*AWAITING (HUMAN )?SIGN-OFF\*\*[^\n]*its only proof did not run/im.test(t);
  assert.ok(covers('- **AWAITING SIGN-OFF** — No machine oracle, or its only proof did not run'));
  assert.ok(!covers('- **AWAITING SIGN-OFF** — No machine oracle'), 'planted text without it must be rejected');
  const lines = bodyOf('acceptance-test-agent').split('\n').filter((l) => /^- \*\*AWAITING (HUMAN )?SIGN-OFF\*\*/.test(l));
  assert.strictEqual(lines.length, 2, 'companion: both definitions were found');
  assert.deepStrictEqual(lines.filter((l) => !covers(l)), []);
});

test('PrAgent_TestResultsAreTheReportLines (AC1, AC2)', () => {
  const results = (t) => (t.match(/^## Test results\n[\s\S]*?(?=^## |^\[Closing reference)/m) || [''])[0];
  const taken = (t) => /Test report:/.test(results(t)) && !/\bN\/A\b|require deployed env/i.test(results(t));
  assert.ok(taken('## Test results\n[the lines of `Test report:`]\n\n[Closing reference]\n'));
  assert.ok(!taken('## Test results\nTests: [result, otherwise "N/A"]\n[`Test report:`]\n\n[Closing reference]\n'), 'planted N/A must be rejected');
  assert.ok(!taken('## Test results\nTests: [result]\n\n[Closing reference]\n\nTest report: elsewhere\n'), 'planted text without the lines must be rejected');
  assert.ok(taken(bodyOf('story-pr-agent')), 'agents/story-pr-agent.md, "Test results"');
});
