'use strict';
// The planning agents and tests that are already red, flaky or slow on the base branch, or a suite that cannot
// run on this computer: the build has its own rules for them (/implement), so they are facts in the brief and
// the plan, never plan-gate questions or left-out work. Every check reads an agent BELOW its `## Interface`
// block and is tried on planted opposite text.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, flat, interfaceBlockOf } = require('./helpers.js');

const bodyOf = (name) => {
  const text = readAgent(name);
  return text.replace(interfaceBlockOf(text), '');
};
const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k].test(flat(text)));
function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

const SHARED = {
  'never an open question': /already red, flaky or over the unit-test limit on the base branch[^.]*suite that cannot run on this computer[^.]*\bnever an open question\b/i,
  'never left out': /\bnever\b[^.]*\bleft out, deferred or registered for later\b/i,
  'the build handles it': /\bbuild\b[^.]*\b(sorts, repairs or asks)\b[^.]*\bown rules\b/i,
};
const SHARED_GOOD = 'A test that is already red, flaky or over the unit-test limit on the base branch, and a suite that '
  + 'cannot run on this computer, is never an open question. It is never planned as left out, deferred or registered '
  + 'for later. The build sorts, repairs or asks about it by its own rules.';
const SHARED_PLANTS = {
  'never an open question': ['never an open question', 'an open question'],
  'never left out': ['never planned as left out', 'planned as left out'],
  'the build handles it': ['The build sorts', 'The plan sorts'],
};

test('Agents_UnderstandAgentNeverAsksAboutBaseBranchRedsOrASuiteThatCannotRun', () => {
  const checks = { ...SHARED, 'a known fact under point 6': /one line\b[^.]*\bpoint 6\b[^.]*what was seen/i };
  rejectsPlants(checks, `${SHARED_GOOD} Write one line for each under point 6: the test or suite and what was seen.`, {
    ...SHARED_PLANTS,
    'a known fact under point 6': ['under point 6', 'under point 10'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-understand-agent.md')), [], 'agents/story-understand-agent.md, below its Interface');
});

test('Agents_PlannerNamesThemAsKnownFactsAndKeepsTheProof', () => {
  const checks = {
    ...SHARED,
    'one line each under its own heading': /## Known on the base branch`[^.]*one line\b[^.]*what was seen/i,
    'no repair planned unless a criterion asks': /\bnot plan\b[^.]*\brepair\b[^.]*\bunless a criterion\b[^.]*\basks\b/i,
    'the proof stays': /only such a suite can prove keeps that suite as its Proof\b[^.]*\bnot weakened\b[^.]*\bnot replaced\b/i,
  };
  const good = `${SHARED_GOOD} Name each under \`## Known on the base branch\`, one line: the test or suite and what was seen. `
    + 'Do not plan its repair either, unless a criterion of the ticket asks for it. A criterion that only such a suite '
    + 'can prove keeps that suite as its Proof: it is not weakened and not replaced by another proof.';
  rejectsPlants(checks, good, {
    ...SHARED_PLANTS,
    'one line each under its own heading': ['## Known on the base branch', '## Probes'],
    'no repair planned unless a criterion asks': ['Do not plan its repair', 'Plan its repair'],
    'the proof stays': ['keeps that suite as its Proof', 'gets another Proof'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('implement-planner-agent.md')), [], 'agents/implement-planner-agent.md, below its Interface');
});

test('Agents_PlanFormatHasTheKnownFactsHeadingBeforeTheStorySections', () => {
  const format = (t) => (t.match(/^```markdown\n## Story order[\s\S]*?^```$/m) || [''])[0];
  const before = (t) => {
    const block = format(t);
    const known = block.indexOf('\n## Known on the base branch\n');
    return known !== -1 && known < block.indexOf('\n## Story #<sid>');
  };
  assert.ok(before('```markdown\n## Story order\n\n## Known on the base branch\n\n## Story #<sid> — t\n```'));
  assert.ok(!before('```markdown\n## Story order\n\n## Story #<sid> — t\n\n## Known on the base branch\n```'), 'a heading after the sections must be rejected');
  assert.ok(before(bodyOf('implement-planner-agent.md')), 'the Plan format block of implement-planner-agent');
});
