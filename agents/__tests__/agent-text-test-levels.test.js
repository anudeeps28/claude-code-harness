'use strict';
// The agents' own text for the three test levels, the unit-test limit and "nothing tested twice"
// (story #6jFJx5Qx53RwWV82). What /implement and rules/ say is in
// skills/implement/__tests__/test-levels.probe.test.js. Every check reads an agent BELOW its approved
// `## Interface` block, so the block alone cannot satisfy it, and each is tried on planted opposite text.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, agentFiles, flat, interfaceBlockOf } = require('./helpers.js');

const bodyOf = (name) => {
  const text = readAgent(name);
  return text.replace(interfaceBlockOf(text), '');
};
const sentences = (t) => flat(String(t).replace(/\n\s*\n|\n(?=\s*[-|#*] )/g, '. ')).split(/(?<=[.!?])\s+/);
const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k](text));

function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

const has = (re) => (t) => re.test(flat(t));

test('SuiteRunner_NamesASlowUnitTestWithItsTime', () => {
  const checks = {
    'the brief gives the limit': has(/unit-test limit/i),
    'a slow line with name, time and limit': has(/`slow:` line[^.]*\bname\b[^.]*\btime\b[^.]*\blimit\b/i),
    'run once more, lower time counts': has(/run (it )?once more on its own[^.]*lower time counts/i),
    'unmeasured is said': has(/unit test times: not measured \(<why>\)/i),
    'unmeasured is never all fast': has(/never (read|reported) (it )?as ["'`]?all fast/i),
  };
  rejectsPlants(checks, 'The brief may give the unit-test limit. Per unit test over it, one `slow:` line with its name, measured time and the limit. It is run once more on its own, and the lower time counts. With no times, say `unit test times: not measured (<why>)`; it is never read as "all fast".', {
    'the brief gives the limit': ['give the unit-test limit', 'give no limit'],
    'a slow line with name, time and limit': ['measured time and the limit', 'nothing else'],
    'run once more, lower time counts': ['the lower time counts', 'the higher time counts'],
    'unmeasured is said': ['unit test times: not measured (<why>)', 'all unit tests fast'],
    'unmeasured is never all fast': ['never read as', 'read as'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('suite-runner.md')), [], 'agents/suite-runner.md, below its Interface');
});

// The reviewer's "Rules and quality" mode bullet.
const rulesMode = (t) => (String(t).match(/^- \*\*Rules and quality:\*\*[\s\S]*?(?=^- \*\*|^## |^Do not |(?![\s\S]))/m) || [''])[0];

test('Reviewer_ARepeatedProofIsAFinding', () => {
  const repeated = (t) => sentences(rulesMode(t)).some((s) => /already proves|tested twice|proven twice/i.test(s)
    && /\bfinding\b/i.test(s) && /\bboth tests\b/i.test(s) && !/\b(not|never) a finding|\bno finding/i.test(s));
  const good = '- **Rules and quality:** A test that repeats what a unit test already proves is a finding that names both tests.\n';
  assert.ok(repeated(good), 'planted correct text must pass');
  assert.ok(!repeated(good.replace('is a finding', 'is not a finding')), 'planted "not a finding" must be rejected');
  assert.ok(!repeated(good.replace('that names both tests', 'only')), 'a finding that does not name both tests must be rejected');
  assert.ok(repeated(bodyOf('story-reviewer.md')), 'story-reviewer, Rules and quality: a repeated proof is a finding naming both tests');
});

test('Reviewer_JudgesOnlyTheStorysOwnTests', () => {
  const checks = {
    'the added and changed tests': (t) => /tests the story added or changed/i.test(flat(rulesMode(t))) && /test-rules\.md/.test(rulesMode(t)),
    'never the older tests': (t) => sentences(rulesMode(t)).some((s) => /\b(never|not)\b[^.]*(tests that were there before|older tests)/i.test(s)),
  };
  rejectsPlants(checks, '- **Rules and quality:** judge the tests the story added or changed against `test-rules.md`, and never the tests that were there before.\n', {
    'the added and changed tests': ['tests the story added or changed', 'whole test suite'],
    'never the older tests': ['and never the tests', 'and also the tests'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-reviewer.md')), [], 'story-reviewer, Rules and quality mode');
});

test('Planner_CommandsSayWhichTestsAreUnitAndPrintTimes', () => {
  const checks = {
    'which tests are unit tests': has(/which tests are unit tests/i),
    "each test's time": has(/prints each test's (own )?time/i),
    'the table it reads': has(/rules\/test-philosophy\.md[^.]*\btime|\btime[^.]*rules\/test-philosophy\.md/i),
  };
  rejectsPlants(checks, "Say which tests are unit tests, with the command that prints each test's own time, from the table in `rules/test-philosophy.md` of time flags.", {
    'which tests are unit tests': ['which tests are unit tests', 'the build command only'],
    "each test's time": ["prints each test's own time", "prints only a total"],
    'the table it reads': ['rules/test-philosophy.md', 'memory'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('implement-planner-agent.md')), [], 'agents/implement-planner-agent.md, below its Interface');
});

test('Reviewer_AScreenThatIsNoJourneyIsNotProvenEndToEnd', () => {
  const holds = (t) => /screen that is (no|not a) critical journey[^.]*not proven end.to.end/i.test(flat(rulesMode(t)));
  const good = '- **Rules and quality:** a screen that is no critical journey not proven end to end.\n';
  assert.ok(holds(good), 'planted correct text must pass');
  assert.ok(!holds(good.replace('not proven end to end', 'proven end to end')), 'planted opposite must be rejected');
  assert.ok(holds('- **Rules and quality:** A screen that is no critical journey is not proven end to end.\n'), 'the same rule with "is" must pass');
  assert.ok(holds(bodyOf('story-reviewer.md')), 'story-reviewer, Rules and quality: a screen that is no critical journey is not proven end to end');
});

test('Reviewer_TakesTheJourneysFromItsBrief', () => {
  const checks = {
    'from the brief': has(/critical journeys are (the ones )?(your|the) brief (gives|carries)/i),
    'none given is said': has(/(gives|carries) none[^.]*\bsay so\b/i),
    'none given raises no finding': has(/raise no journey finding/i),
  };
  rejectsPlants(checks, 'The critical journeys are the ones your brief gives; when it gives none, say so and raise no journey finding.', {
    'from the brief': ['your brief gives', 'you work out'],
    'none given is said': ['say so', 'guess them'],
    'none given raises no finding': ['raise no journey finding', 'raise a journey finding'],
  });
  assert.deepStrictEqual(missing(checks, rulesMode(bodyOf('story-reviewer.md'))), [], 'story-reviewer, Rules and quality mode');
});

test('Reviewer_LeavesTheTimingToTheSuiteRunner', () => {
  const times = (t) => /time limit|unit-test limit|over the limit|\bslow\b/i.test(flat(rulesMode(t)));
  assert.ok(times('- **Rules and quality:** no unit test over the time limit.\n'), 'the old clause must be rejected');
  assert.ok(rulesMode(bodyOf('story-reviewer.md')), 'the mode bullet must be found');
  assert.ok(!times(bodyOf('story-reviewer.md')), 'story-reviewer has no limit and no times: suite-runner does that job');
});

test('Planner_PlansEachProofAtItsLevel', () => {
  const checks = {
    'the lowest level': has(/each proof at the lowest level that can prove it/i),
    'a screen that is no journey gets ui-automation': has(/screen that is (not on a|no|not a) critical journey gets `ui-automation`/i),
    'e2e only for a journey': has(/`e2e` is only for a critical journey/i),
  };
  rejectsPlants(checks, 'Plan each proof at the lowest level that can prove it. A screen that is not on a critical journey gets `ui-automation`; `e2e` is only for a critical journey.', {
    'the lowest level': ['lowest level', 'highest level'],
    'a screen that is no journey gets ui-automation': ['gets `ui-automation`', 'gets `e2e`'],
    'e2e only for a journey': ['is only for a critical journey', 'is for every screen'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('implement-planner-agent.md')), [], 'agents/implement-planner-agent.md, below its Interface');
});

test('Planner_ProposesTheJourneysInThePlansGoalNotAsAQuestion', () => {
  const checks = {
    'in the Goal, Feature and single story alike': has(/with no list, propose them in the plan's `## Goal`[\s\S]{0,200}?Feature[\s\S]{0,100}?single story[\s\S]{0,100}?alike/i),
    'not an open question': (t) => /\b(not|never) an open question/i.test(flat(t)) && !/add an open question that proposes/i.test(flat(t)),
  };
  rejectsPlants(checks, "With no list, propose them in the plan's `## Goal`, for a Feature and a single story alike. It is not an open question.", {
    'in the Goal, Feature and single story alike': ['and a single story alike', 'and ask about a single story'],
    'not an open question': ['It is not an open question', 'It is an open question'],
  });
  const body = bodyOf('implement-planner-agent.md');
  assert.deepStrictEqual(missing(checks, body), [], 'agents/implement-planner-agent.md, below its Interface');
  assert.match(body.slice(body.indexOf('## Plan format')), /^## Goal\b/m, "the plan format holds a single story's `## Goal`");
});

// The same scan as test-levels.probe, over the agents (a test of /implement may not read an agent's file).
const sendsEveryScreenToE2e = (s) =>
  /(\bscreens?\b|\bUI\b(?![- ]automation))[^.;,]*?(?<!\b(not|never) )\b(gets?|needs?|has|have|requires?|maps? to|(is|are) (proven|tested)( by| with)?) ((?!no\b)[\w-]+ ){0,2}?`?(end.to.end|e2e)/i.test(s)
  && !/\bunless\b[^.]*critical journey|(?<!\bnot )\bonly (if|when)\b[^.]*critical journey/i.test(s);

// The demand is what is rejected: a screen (or a criterion about one) gets or needs an end-to-end test.
const SCREEN_ACCEPTED = [
  'Do not write an end-to-end test for a single screen.',
  'End-to-end tests are for critical journeys, never for a single screen.',
  'A screen needs no end-to-end test unless it is a critical journey.',
  'A screen that is not on a critical journey gets `ui-automation`; `e2e` is for a journey.',
  'A criterion about a screen is proven by a test of that screen, and by an end-to-end test only when it is a critical journey.',
];
const SCREEN_REJECTED = [
  'Every screen needs an end-to-end test, or a critical journey does.',
  'A criterion about a screen gets an end-to-end test even when it is not a critical journey.',
  'Every screen gets an end-to-end test.',
  'A criterion about a screen also gets an end-to-end test that drives the screen',
  'Every screen criterion gets an e2e test, critical journey or not.',
  'Every screen gets an end-to-end test, not only a critical journey.',
];

test('Rules_NoFileSendsEveryScreenCriterionToEndToEnd', () => {
  for (const s of SCREEN_ACCEPTED) assert.ok(!sentences(s).some(sendsEveryScreenToE2e), `must be accepted: ${s}`);
  for (const s of SCREEN_REJECTED) assert.ok(sentences(s).some(sendsEveryScreenToE2e), `must be rejected: ${s}`);
  const files = agentFiles();
  assert.ok(files.includes('story-reviewer.md') && files.includes('implement-planner-agent.md'), 'the scan must reach the agents');
  const found = files.flatMap((f) => sentences(readAgent(f)).filter(sendsEveryScreenToE2e).map((s) => `${f}: ${s}`));
  assert.deepStrictEqual(found, [], 'no agent may send every screen criterion to an end-to-end test');
});
