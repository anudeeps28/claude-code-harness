'use strict';
// The agents' own text for story #6j2VR38QPm6PH6GR (sort red tests before fixing them) and two items
// carried into it. What /implement and rules/ say is in skills/implement/__tests__/red-tests.probe.test.js.
// Every check reads an agent BELOW its approved `## Interface` block, so the block alone cannot satisfy it,
// and each is tried on planted opposite text.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, agentFiles, flat, interfaceBlockOf, suiteRunningAgents, allAgentTexts } = require('./helpers.js');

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

// These run commands but never a whole suite.
const NO_WHOLE_SUITE = {
  'story-builder': 'runs only the tests its own job touches',
  'debug-agent': 'runs one feedback loop',
  'architect-reviewer-agent': 'runs the migrate command',
};

test('Agents_EveryAgentThatRunsASuiteReportsDuration (AC3)', () => {
  const reports = (t) => /\bduration\b[^.]*\bseconds\b|\bseconds\b[^.]*\bduration\b/i.test(flat(t));
  assert.ok(reports('Per whole suite, its result and duration in seconds.'));
  assert.ok(!reports('Per whole suite, its result.'), 'planted text with no duration must be rejected');
  const running = suiteRunningAgents(allAgentTexts()).filter((n) => !NO_WHOLE_SUITE[n]);
  for (const n of ['suite-runner', 'prover', 'acceptance-test-agent', 'evaluator-agent']) assert.ok(running.includes(n), `the scan must reach ${n}`);
  assert.deepStrictEqual(running.filter((n) => !reports(bodyOf(`${n}.md`))), [], 'agents that run a suite and report no duration');
});

test('Agents_SuiteRunnerRunsOneTestAloneAndReportsATimeout (AC1)', () => {
  const checks = {
    'one failing test alone': /one failing test[^.]*\balone\b/i,
    'a longer limit when told': /longer limit/i,
    'a timeout is named with its limit': /`timeout`[^.]*\blimit\b/i,
  };
  rejectsPlants(checks, 'The brief may name one failing test to run alone, with a longer limit when told. A test that only ran out of time is `timeout` with the limit it hit.', {
    'one failing test alone': ['one failing test to run alone', 'the whole suite'],
    'a longer limit when told': ['a longer limit', 'the same limit'],
    'a timeout is named with its limit': ['`timeout` with the limit it hit', 'failed'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('suite-runner.md')), [], 'agents/suite-runner.md, below its Interface');
});

test('Agents_PrAgentPutsTheTestReportInTheDescription (AC2)', () => {
  const checks = { 'as given': /`Test report:`[^.]*\bPR description\b[^.]*\bas given\b|\bPR description\b[^.]*`Test report:`[^.]*\bas given\b/i };
  rejectsPlants(checks, 'Put the `Test report:` in the PR description as given.', { 'as given': ['as given', 'summed up'] });
  assert.deepStrictEqual(missing(checks, bodyOf('story-pr-agent.md')), [], 'agents/story-pr-agent.md, below its Interface');
});

test('Agents_NoAgentHandsOverARawGitPush (carry-in 1)', () => {
  const raw = (t) => String(t).split('\n').some((l) => /^\s*git push\b/.test(l));
  assert.ok(raw('```bash\ngit push origin <branch-name>\n```'), 'the raw push must be caught');
  assert.ok(!raw('```bash\nnode .claude/skills/implement/bin/worktree.js git -- push -u origin <branch-name>\n```'));
  const files = agentFiles();
  assert.ok(files.includes('story-pr-agent.md'), 'the scan must reach story-pr-agent');
  assert.deepStrictEqual(files.filter((f) => raw(readAgent(f))), [], 'a raw push skips the password scan');
  assert.match(bodyOf('story-pr-agent.md'), /worktree\.js git -- push -u origin <branch-name>/, 'the push goes through the scan');
  const global = (t) => /no `\.claude\/skills\/implement`[^.]*`~\/\.claude\/skills\/implement\/bin\/worktree\.js`/.test(flat(t));
  assert.ok(global('When the project has no `.claude/skills/implement`, the path is `~/.claude/skills/implement/bin/worktree.js`.'));
  assert.ok(!global('The path is `.claude/skills/implement/bin/worktree.js`.'), 'planted project-only path must be rejected');
  assert.ok(global(bodyOf('story-pr-agent.md')), 'the push line works on a global install');
});

test('Agents_AcceptanceAsksIntegrationTestsOnlyAtARealBoundary (carry-in 2)', () => {
  const checks = {
    'only at a real boundary': /only (at|where)[^.]*(real boundary|parts meet)/i,
    'no repeat of a unit test': /(never|not|no)\b[^.]*\brepeats?\b[^.]*unit test|unit test already proves[^.]*(not|no) (be )?(repeated|missing)/i,
  };
  rejectsPlants(checks, 'An integration test is needed only at a real boundary, and it never repeats what a unit test proves.', {
    'only at a real boundary': ['only at a real boundary', 'for any component interaction'],
    'no repeat of a unit test': ['and it never repeats', 'and it repeats'],
  });
  const step = (bodyOf('acceptance-test-agent.md').match(/^## Step 5\b[\s\S]*?(?=^## Step 6\b)/m) || [''])[0];
  assert.ok(step, 'Step 5 must be found');
  assert.deepStrictEqual(missing(checks, step), [], 'acceptance-test-agent, Step 5');
});
