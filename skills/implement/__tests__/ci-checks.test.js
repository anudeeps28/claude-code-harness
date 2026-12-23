'use strict';
// Story #6jFMG2jhrRmmHXr2: when a suite may be left to CI (`covers`), and what CI's answer means (`decide`,
// `result`). Every expected value is written by hand.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'ci-checks.js');
const { covers, decide } = require(SCRIPT);

const tmp = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// ── covers (AC1) ─────────────────────────────────────────────────────

const ON_PR = ['on:', '  pull_request:', '    branches: [main]'];
const job = ({ id = 'e2e', name = 'E2E', extra = [], run = 'npm run test:e2e' } = {}) => [
  `  ${id}:`, ...(name ? [`    name: ${name}`] : []), '    runs-on: ubuntu-latest', ...extra,
  '    steps:', '      - uses: actions/checkout@v4', `      - run: ${run}`,
];
const workflow = (on = ON_PR, ...jobs) => ['name: CI', ...on, '', 'jobs:', ...(jobs.length ? jobs : [job()]).flat(), ''].join('\n');
const MATRIX = ['    strategy:', '      matrix:', '        node: [20, 22]'];
const AZURE = (pr) => [
  ...pr, '', 'jobs:', '  - job: e2e', '    displayName: E2E', '    steps:', '      - script: npm run test:e2e', '',
].join('\n');
const PR = ['pr:', '  branches:', '    include: [main]'];
const LINT = { id: 'lint', name: 'Lint', run: 'npm run lint' };
const WF = '.github/workflows/ci.yml';

test('Covers_JobOnPullRequestsOnly (AC1)', (t) => {
  const root = tmp(t, 'covers-');
  let n = 0;
  const asked = (files, check = 'E2E', suite = 'e2e', base = 'main') => {
    const work = path.join(root, String(n++));
    fs.mkdirSync(work);
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      fs.writeFileSync(path.join(work, file), text);
    }
    return covers({ work, suite, check, base });
  };
  const one = (text, check) => asked({ [WF]: text }, check);
  // A workflow with these lines under pull_request, asked for a PR into `base`.
  const filtered = (lines, base = 'main') => asked({ [WF]: workflow(['on:', '  pull_request:', ...lines.map((l) => `    ${l}`)]) }, 'E2E', 'e2e', base);
  // The e2e job with a second, always-run unit step, and the e2e step under `extra` lines.
  const twoSteps = (extra) => one(workflow(ON_PR, [
    ...job({ id: 'all', name: 'All', run: 'npm test' }), '      - run: npm run test:e2e', ...extra,
  ]), 'All');
  const needs = (value, first) => one(workflow(ON_PR, job({ ...LINT, extra: first }), job({ extra: [`    needs: ${value}`] })));
  const azureWith = (from, to) => asked({ 'azure-pipelines.yml': AZURE(PR).replace(from, to) });
  const staged = (condition) => asked({ 'azure-pipelines.yml': [
    ...PR, 'stages:', '  - stage: test', ...condition, '    jobs:', '      - job: e2e', '        displayName: E2E',
    '        steps:', '          - script: npm run test:e2e', '',
  ].join('\n') });

  const found = {
    'pull_request with branches': one(workflow()),
    'a list of events': one(workflow(['on: [push, pull_request]'])),
    'one event': one(workflow(['on: pull_request'])),
    'CRLF line ends': one(workflow().replace(/\n/g, '\r\n')),
    'a .yaml file': asked({ '.github/workflows/e2e.yaml': workflow() }),
    'the second workflow of two': asked({ '.github/workflows/a.yml': workflow(['on: push']), [WF]: workflow() }),
    'a job with no name is its id': one(workflow(ON_PR, job({ name: null })), 'e2e'),
    'a job if that holds on a pull request': one(workflow(ON_PR, job({ extra: ["    if: github.event_name == 'pull_request'"] }))),
    'a matrix value in the name': one(workflow(ON_PR, job({ name: 'E2E (Node ${{ matrix.node }})', extra: MATRIX })), 'E2E (Node 22)'),
    'a matrix job with no name': one(workflow(ON_PR, job({ name: null, extra: MATRIX })), 'e2e (20)'),
    'an Azure job by its displayName': asked({ 'azure-pipelines.yml': AZURE(PR) }),
    'an Azure job with no displayName is its id': asked({ 'azure-pipelines.yml': AZURE(PR).replace('    displayName: E2E\n', '') }, 'e2e'),
    'the suite only in the job id': one(workflow(ON_PR, job({ name: 'Browser', run: 'make check' })), 'Browser'),
    'the suite only in the job name': one(workflow(ON_PR, job({ id: 'browser', name: 'Browser e2e', run: 'make check' })), 'Browser e2e'),
    'the suite only in a step name': one(workflow(ON_PR, [...job({ id: 'browser', name: 'Browser', run: 'make check' }), '      - name: Run e2e tests', '        run: make all']), 'Browser'),
    'no filter at all': filtered([]),
    'a block list of branches': filtered(['branches:', '  - main']),
    'a branch pattern with *': filtered(['branches: ["release/*"]'], 'release/2'),
    'a branch pattern with **': filtered(["branches: ['release/**']"], 'release/2/hot'),
    'types with opened and synchronize': filtered(['types: [opened, synchronize, reopened]']),
    'a step if that holds': twoSteps(['        if: always()']),
    'a needed job that runs': needs('lint', []),
    'an Azure stage with no condition': staged([]),
  };
  assert.deepStrictEqual(Object.keys(found).filter((k) => found[k] !== true), [], 'each of these is a job that runs the suite on pull requests');

  const notFound = {
    'no CI file at all': asked({}),
    'runs only on push': one(workflow(['on:', '  push:', '    branches: [main]'])),
    'runs only on a release': one(workflow(['on:', '  release:', '    types: [published]'])),
    'runs only on a schedule': one(workflow(['on:', '  schedule:', "    - cron: '0 3 * * *'"])),
    'pull_request only in a comment': one(workflow(['on:', '  # pull_request:', '  push:'])),
    'a job if for push only': one(workflow(ON_PR, job({ extra: ["    if: github.event_name == 'push'"] }))),
    'a job if for the main branch ref': one(workflow(ON_PR, job({ extra: ["    if: github.ref == 'refs/heads/main'"] }))),
    'a job if that excludes pull requests': one(workflow(ON_PR, job({ extra: ["    if: github.event_name != 'pull_request'"] }))),
    'a check name that is not in the file': one(workflow(), 'Browser tests'),
    'a check name only in a comment': one(workflow(ON_PR, ['  # name: E2E', ...job({ id: 'lint', name: 'Lint', run: 'npm run lint' })])),
    'a name that only starts with the check': one(workflow(ON_PR, job({ id: 'win', name: 'E2E Windows' }))),
    'the job does not run this suite': one(workflow(ON_PR, job(LINT)), 'Lint'),
    'the suite only in a comment of the job': one(workflow(ON_PR, job({ ...LINT, run: 'npm run lint # not test:e2e', extra: ['    # e2e runs elsewhere'] })), 'Lint'),
    'another job runs the suite': one(workflow(ON_PR, job(LINT), job()), 'Lint'),
    'the suite only inside a longer word': asked({ [WF]: workflow(ON_PR, job({ id: 'community', name: 'Community', run: 'npm run test:community' })) }, 'Community', 'unit'),
    'a matrix value that is not in the matrix': one(workflow(ON_PR, job({ name: 'E2E (Node ${{ matrix.node }})', extra: MATRIX })), 'E2E (Node 18)'),
    'a matrix name with its placeholder': one(workflow(ON_PR, job({ name: 'E2E (Node ${{ matrix.node }})', extra: MATRIX })), 'E2E (Node ${{ matrix.node }})'),
    'a workflow outside the workflows folder': asked({ 'docs/ci.yml': workflow() }),
    'an Azure pipeline with pr: none': asked({ 'azure-pipelines.yml': AZURE(['pr: none']) }),
    'another branch than the base': filtered(['branches: [release]']),
    'a branch list and no base known': filtered(['branches: [main]'], null),
    '* does not cross a slash': filtered(['branches: ["release/*"]'], 'release/2/hot'),
    'a negated branch pattern': filtered(["branches: ['**', '!main']"]),
    'a paths filter': filtered(['paths: [docs/**]']),
    'a paths-ignore filter': filtered(['paths-ignore: [docs/**]']),
    'a branches-ignore filter': filtered(['branches-ignore: [release]']),
    'types closed only': filtered(['types: [closed]']),
    'types without synchronize': filtered(['types: [opened]']),
    'a step that never runs': twoSteps(['        if: false']),
    'a step for push only': twoSteps(["        if: github.event_name == 'push'"]),
    'a reusable workflow job': one(workflow(ON_PR, ['  e2e:', '    uses: ./.github/workflows/run.yml']), 'e2e'),
    'a needed job that never runs': needs('lint', ['    if: false']),
    'a needed job in a list that never runs': needs('[lint]', ['    if: false']),
    'a needed job that is not there': needs('build', []),
    'a matrix with include': one(workflow(ON_PR, job({ extra: [...MATRIX, '        include:', '          - node: 24'] })), 'E2E (20)'),
    'a matrix with exclude': one(workflow(ON_PR, job({ extra: [...MATRIX, '        exclude:', '          - node: 22'] })), 'E2E (20)'),
    'a name with an expression that is no matrix value': one(workflow(ON_PR, job({ name: 'E2E ${{ github.ref }}' })), 'E2E ${{ github.ref }}'),
    'an Azure job with a condition that cannot be told': azureWith('    steps:', "    condition: eq(variables.x, 'y')\n    steps:"),
    'an Azure job with a strategy': azureWith('    steps:', '    strategy:\n      parallel: 2\n    steps:'),
    'an Azure step that never runs': asked({ 'azure-pipelines.yml': AZURE(PR).replace('job: e2e\n    displayName: E2E', 'job: all\n    displayName: All')
      .replace('- script: npm run test:e2e', '- script: npm test\n      - script: npm run test:e2e\n        condition: false') }, 'All'),
    'an Azure stage with a condition that cannot be told': staged(['    condition: false']),
  };
  assert.deepStrictEqual(Object.keys(notFound).filter((k) => notFound[k] !== false), [], 'none of these may leave the suite to CI');
});

test('Covers_CommandLineExitsByTheAnswer (AC1)', (t) => {
  const work = tmp(t, 'covers-cli-');
  fs.mkdirSync(path.join(work, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(work, WF), workflow());
  const run = (check, ...more) => spawnSync(process.execPath, [SCRIPT, 'covers', '--work', work, '--suite', 'e2e', '--check', check, ...more], { encoding: 'utf8' }).status;
  assert.strictEqual(run('E2E', '--base', 'main'), 0, 'covered');
  assert.strictEqual(run('Browser tests', '--base', 'main'), 1, 'not covered');
  assert.strictEqual(run('E2E', '--base', 'release'), 1, 'the branch filter does not name that base');
  assert.strictEqual(run('E2E'), 1, 'a branch filter with no base is not covered');
});

// ── decide (AC2) ─────────────────────────────────────────────────────

// The lines of a real `gh run view --log`: job, step and time before the text.
const log = (...lines) => lines.map((l) => `e2e\tRun tests\t2026-12-01T10:00:00.1234567Z ${l}`).join('\n');
const tap = (pass, skipped = 0, fail = 0) => [`# tests ${pass + skipped + fail}`, '# suites 0', `# pass ${pass}`, `# fail ${fail}`, '# cancelled 0', `# skipped ${skipped}`, '# todo 0'];
const spec = (pass, skipped = 0) => [`ℹ tests ${pass + skipped}`, 'ℹ suites 0', `ℹ pass ${pass}`, 'ℹ fail 0', 'ℹ cancelled 0', `ℹ skipped ${skipped}`, 'ℹ todo 0'];
const PASSED_LOG = log(...tap(3));
const checks = (...states) => states.map((state) => ({ name: 'e2e', state }));

test('Decide_EveryAnswerOfCi (AC2)', () => {
  const rows = [
    ['passed with tests in the log', checks('pass'), PASSED_LOG, 'passed'],
    ['passed with no tests', checks('pass'), log(...tap(0)), 'ran nothing'],
    ['passed with the tests skipped', checks('pass'), log(...tap(0, 4)), 'ran nothing'],
    ['passed with some tests skipped', checks('pass'), log(...tap(5, 2)), 'tests skipped'],
    ['failed', checks('fail'), log(...tap(2, 0, 1)), 'failed'],
    ['pending', checks('pending'), '', 'waiting'],
    ['the check was skipped', checks('skipped'), '', 'ran nothing'],
    ['the check never appeared', [], '', 'missing'],
    ['two of the name, one failed', checks('pass', 'fail'), PASSED_LOG, 'failed'],
    ['two of the name, one still pending', checks('pass', 'pending'), PASSED_LOG, 'waiting'],
    ['pending before passed', checks('pending', 'pass'), PASSED_LOG, 'waiting'],
    ['two of the name, both passed, both logs show tests', checks('pass', 'pass'), log(...tap(3), ...tap(3)), 'passed'],
    ['two of the name, only one summary', checks('pass', 'pass'), PASSED_LOG, 'ran nothing'],
    ['two of the name, one log with all skipped', checks('pass', 'pass'), log(...tap(3), ...tap(0, 3)), 'tests skipped'],
    ['two of the name, one log with a skip', checks('pass', 'pass'), log(...tap(3), ...tap(2, 1)), 'tests skipped'],
    ['three of the name, two summaries', checks('pass', 'pass', 'pass'), log(...tap(3), ...tap(3)), 'ran nothing'],
  ];
  assert.deepStrictEqual(rows.map(([what, list, text]) => [what, decide(list, text)]), rows.map(([what, , , answer]) => [what, answer]));
});

test('Decide_ReadsTheLogsOfKnownRunners (AC2)', () => {
  const rows = [
    ['node --test, tap', log(...tap(3)), 'passed'],
    ['node --test, spec', log(...spec(3)), 'passed'],
    ['node --test, spec, all skipped', log(...spec(0, 3)), 'ran nothing'],
    ['jest', log('Test Suites: 1 passed, 1 total', 'Tests:       5 passed, 5 total'), 'passed'],
    ['jest, all skipped', log('Test Suites: 1 skipped, 0 of 1 total', 'Tests:       4 skipped, 4 total'), 'ran nothing'],
    ['jest, some skipped', log('Tests:       1 skipped, 5 passed, 6 total'), 'tests skipped'],
    ['jest, a test file that failed to load', log('Test Suites: 1 failed, 1 passed, 2 total', 'Tests:       5 passed, 5 total'), 'failed'],
    ['vitest, a test file that failed to load', log(' Test Files  1 failed | 1 passed (2)', '      Tests  5 passed (5)'), 'failed'],
    ['playwright', log('Running 5 tests using 1 worker', '  5 passed (10.0s)'), 'passed'],
    ['playwright, a failure', log('  1 failed', '    [chromium] › a.spec.ts:3:5 › signs in', '  4 passed (1.2m)'), 'failed'],
    ['playwright, only a failure', log(...tap(3), '  1 failed', '    [chromium] › a.spec.ts:3:5 › signs in'), 'failed'],
    ['playwright, a flaky test', log('  1 flaky', '    [chromium] › a.spec.ts:3:5 › signs in', '  4 passed (8.1s)'), 'failed'],
    ['playwright, some skipped', log('  2 skipped', '  3 passed (900ms)'), 'tests skipped'],
    ['playwright, all skipped', log(...tap(3), '  2 skipped'), 'tests skipped'],
    ['playwright, only skipped', log('  2 skipped'), 'ran nothing'],
    ['playwright, some did not run', log('  2 did not run', '  3 passed (4s)'), 'tests skipped'],
    ['a passed count with no time', log('  5 passed'), 'ran nothing'],
    ['pytest', log('============================== 5 passed in 1.23s =============================='), 'passed'],
    ['pytest, all skipped', log('============================= 4 skipped in 0.02s =============================='), 'ran nothing'],
    ['pytest, no tests', log('============================ no tests ran in 0.01s ============================'), 'ran nothing'],
    ['dotnet', log('Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12, Duration: 1 s - Shop.Tests.dll (net8.0)'), 'passed'],
    ['dotnet, all skipped', log('Skipped! - Failed:     0, Passed:     0, Skipped:     4, Total:     4, Duration: 3 ms - Shop.Tests.dll (net8.0)'), 'ran nothing'],
    ['two suites that both ran', log(...tap(3), 'Tests:       5 passed, 5 total'), 'passed'],
    ['two suites, one all skipped', log(...tap(3), 'Tests:       4 skipped, 4 total'), 'tests skipped'],
    ['an empty log', '', 'ran nothing'],
    ['no summary at all', log('Run npm run test:e2e', 'Done in 3s.'), 'ran nothing'],
    ['words about passing, no summary', log('echo "all tests passed"', 'all tests passed'), 'ran nothing'],
    ['only the count of test files', log('Test Suites: 1 passed, 1 total'), 'ran nothing'],
  ];
  assert.deepStrictEqual(rows.map(([what, text]) => [what, decide(checks('pass'), text)]), rows.map(([what, , answer]) => [what, answer]));
  assert.notStrictEqual(decide(checks('pass'), log(...tap(2, 0, 1))), 'passed', 'a green check whose log shows a failed test is not passed');
});

// The one meeting point: `result` reads the platform's get-pr-checks.sh.
test('Result_ReadsThePlatformScript (AC2)', (t) => {
  const dir = tmp(t, 'ci-platform-');
  fs.writeFileSync(path.join(dir, 'log.txt'), `${PASSED_LOG}\n`);
  fs.writeFileSync(path.join(dir, 'get-pr-checks.sh'), [
    '#!/bin/bash',
    'here="$(dirname "$0")"',
    'if [ "$1" != "42" ]; then echo \'{"error": "no such PR"}\' >&2; exit 1; fi',
    'if [ -z "$2" ]; then',
    '  echo \'[{"name":"e2e-windows","state":"fail"},{"name":"e2e","state":"pass"},{"name":"slow","state":"pending"}]\'',
    'elif [ "$2" = "e2e" ]; then cat "$here/log.txt"',
    'else echo \'{"error": "no log"}\' >&2; exit 1; fi',
    '',
  ].join('\n'));
  const result = (pr, check) => spawnSync(process.execPath, [SCRIPT, 'result', '--pr', pr, '--check', check, '--platform-dir', dir], { encoding: 'utf8' });
  const answer = (check) => {
    const r = result('42', check);
    return [r.status, r.stdout.trim()];
  };
  assert.deepStrictEqual(answer('e2e'), [0, 'passed'], 'the check of exactly that name, not the longer one');
  assert.deepStrictEqual(answer('e2e-windows')[1], 'failed');
  assert.deepStrictEqual(answer('slow'), [0, 'waiting']);
  assert.deepStrictEqual(answer('e2'), [0, 'waiting'], 'not listed while another check is pending: a job behind "needs" comes late');
  const script = path.join(dir, 'get-pr-checks.sh');
  const busy = fs.readFileSync(script, 'utf8');
  fs.writeFileSync(script, busy.replace(',{"name":"slow","state":"pending"}', ''));
  assert.deepStrictEqual(answer('e2'), [0, 'missing'], 'nothing pending: it never appeared');
  fs.writeFileSync(script, busy);

  // Stderr says what was read in the log, so the person's question can say why.
  const said = (text) => {
    fs.writeFileSync(path.join(dir, 'log.txt'), `${text}\n`);
    const r = result('42', 'e2e');
    return { answer: r.stdout.trim(), why: r.stderr.trim() };
  };
  for (const [text, answerWord, why] of [
    // The counts say their own limit: a second test command that prints no summary cannot be seen.
    [PASSED_LOG, 'passed', /^[^\n]*\b3 passed\b[^\n]*\b0 failed\b[^\n]*\b0 skipped\b[^\n]*prints none is not seen[^\n]*$/],
    [log(...tap(5, 2)), 'tests skipped', /^[^\n]*\b5 passed\b[^\n]*\b0 failed\b[^\n]*\b2 skipped\b[^\n]*$/],
    [log('Done in 3s.'), 'ran nothing', /^[^\n]*no test summary found[^\n]*$/],
  ]) {
    const got = said(text);
    assert.strictEqual(got.answer, answerWord, 'stdout stays the one answer');
    assert.match(got.why, why);
  }

  const failed = result('99', 'e2e');
  assert.notStrictEqual(failed.status, 0, 'a failed lookup is an error');
  assert.doesNotMatch(failed.stdout, /waiting|missing|passed/, 'never an answer about the check');
  assert.match(failed.stderr, /no such PR|get-pr-checks/);
});
