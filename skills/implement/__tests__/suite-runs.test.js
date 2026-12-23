'use strict';
// Story #6j2VR38QPm6PH6GR (AC3): progress.log records how long every whole-suite run took.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'suite-runs.js');
const { suiteLine, readSuiteRuns, latestPerSuite } = require(SCRIPT);

const SECONDS = /\b42s\b|\bseconds[=: ]42\b/;
const counts = { passed: 7, failed: 2, skipped: 1 };
const KINDS = {
  'a passing suite': [{ passed: 7, failed: 0, skipped: 0 }, /\b7\b/],
  'a red suite': [counts, /\b2\b/],
  'no tests': [{ noTests: true }, /no tests/i],
  'a failed build': [{ buildFailed: true }, /build failed/i],
  'did not run': [{ didNotRun: 'docker is not installed' }, /docker is not installed/],
  'a long reason': [{ didNotRun: 'x'.repeat(500) }, /x{20}/],
};

test('SuiteLine_EveryKindOfResultHasItsSeconds (AC3)', () => {
  for (const [kind, [result, shows]] of Object.entries(KINDS)) {
    const line = suiteLine({ suite: 'unit', seconds: 42, ...result });
    // progress.js keeps the first 200 characters of a detail.
    const kept = String(line).slice(0, 200);
    assert.match(kept, SECONDS, kind);
    assert.match(kept, /\bunit\b/, kind);
    assert.match(String(line), shows, kind);
  }
  for (const [what, record] of Object.entries({
    'no duration': { suite: 'unit', ...counts },
    'a ; in the name': { suite: 'unit;x', seconds: 42, ...counts },
    'an empty reason': { suite: 'unit', seconds: 42, didNotRun: '' },
    'a reason holding "passed"': { suite: 'unit', seconds: 42, didNotRun: 'all passed' },
  })) {
    assert.throws(() => suiteLine(record), Error, what);
  }
  // The word pass would stop the PR gate, so the reason is refused when it is recorded.
  for (const reason of ['no pass for the lab', 'it passes on CI', 'PASSED there']) {
    assert.throws(() => suiteLine({ suite: 'e2e', seconds: 1, didNotRun: reason }), /\breason\b.*\bpass/i, reason);
  }
  assert.match(suiteLine({ suite: 'e2e', seconds: 1, didNotRun: 'the password is not set' }), /the password is not set/);
});

test('LatestPerSuite_LastRecordWins: the last Feature-level record of each suite (AC3, AC5)', () => {
  const run = (suite, result, seconds, extra = {}) => ({ suite, result, seconds, ...extra });
  const records = Object.freeze([
    run('unit', 'failed', 10),
    run('e2e', 'did-not-run', 1, { reason: 'docker is not installed' }),
    run('unit', 'passed', 11),
    run('unit', 'failed', 12, { story: '201' }),
    run('integration', 'passed', 13, { story: '201' }),
  ]);
  const bySuite = [...latestPerSuite(records)].sort((a, b) => a.suite.localeCompare(b.suite));
  assert.deepStrictEqual(bySuite, [
    run('e2e', 'did-not-run', 1, { reason: 'docker is not installed' }),
    run('unit', 'passed', 11),
  ]);
  // Did not run then ran, and ran then did not run: the last one counts either way.
  const missed = run('e2e', 'did-not-run', 1, { reason: 'docker is not installed' });
  const ran = run('e2e', 'passed', 30);
  assert.deepStrictEqual(latestPerSuite([missed, ran]), [ran]);
  assert.deepStrictEqual(latestPerSuite([ran, missed]), [missed]);
});

test('SuiteRuns_LineReachesProgressLog (AC3)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-runs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, 'record', '--root', root, ...args], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  record('--feature', '1', '--story', '201', '--suite', 'unit', '--seconds', '42', '--passed', '7', '--failed', '2', '--skipped', '1');
  const log = path.join(root, 'tasks', 'features', '1', 'progress.log');
  assert.ok(fs.existsSync(log), 'progress.log is written');
  const line = fs.readFileSync(log, 'utf8').trim();
  assert.match(line, /feature=1 story=201 event=suite-run /);
  assert.match(line, SECONDS);

  record('--feature', '1', '--suite', 'unit', '--seconds', '5', '--passed', '9', '--failed', '0', '--skipped', '0');
  record('--feature', '1', '--suite', 'lint', '--seconds', '2', '--no-tests');
  record('--feature', '1', '--suite', 'build', '--seconds', '3', '--build-failed');
  record('--feature', '1', '--suite', 'e2e', '--seconds', '9', '--did-not-run', 'x'.repeat(500));
  const read = readSuiteRuns(root, { feature: '1' });
  assert.deepStrictEqual(read.slice(0, 4), [
    { suite: 'unit', seconds: 42, result: 'failed', passed: 7, failed: 2, skipped: 1, story: '201' },
    { suite: 'unit', seconds: 5, result: 'passed', passed: 9, failed: 0, skipped: 0 },
    { suite: 'lint', seconds: 2, result: 'no-tests' },
    { suite: 'build', seconds: 3, result: 'build-failed' },
  ]);
  assert.strictEqual(read.length, 5);
  const { reason, ...long } = read[4];
  assert.deepStrictEqual(long, { suite: 'e2e', seconds: 9, result: 'did-not-run' });
  assert.match(reason, /^x{50,}$/, 'a long reason is cut, not lost, and the duration survives');

  // A standalone run's records are its own run level: no story key, so latestPerSuite reports them.
  record('--story', '42', '--suite', 'unit', '--seconds', '4', '--passed', '1', '--failed', '0', '--skipped', '0');
  assert.deepStrictEqual(readSuiteRuns(root, { story: '42' }), [
    { suite: 'unit', seconds: 4, result: 'passed', passed: 1, failed: 0, skipped: 0 },
  ]);
});

// Story #6j2VR4rpGGvvPPgR.
test('SuiteRuns_ACrashedSuiteIsRecordedAndReportedAsCrashed (AC5)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-crash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const node = (script, ...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', script), ...args, '--root', root, '--story', '42'], { encoding: 'utf8' });
  const record = (...args) => node('suite-runs.js', 'record', '--suite', 'e2e', '--seconds', '4', ...args);

  const ok = record('--passed', '3', '--failed', '1', '--skipped', '0', '--crashed');
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.deepStrictEqual(readSuiteRuns(root, { story: '42' }), [
    { suite: 'e2e', seconds: 4, result: 'failed', passed: 3, failed: 1, skipped: 0, crashed: true },
  ]);
  const report = node('run-report.js');
  assert.match(report.stdout, /^- e2e: 3 passed, 1 failed, 0 skipped, then crashed \(4s\)$/m, report.stderr);

  // A crash is a failure: it is refused on any result that is not one, and nothing is recorded.
  for (const args of [['--passed', '3', '--failed', '0', '--skipped', '0', '--crashed'], ['--build-failed', '--crashed'], ['--no-tests', '--crashed']]) {
    const bad = record(...args);
    assert.strictEqual(bad.status, 2, args.join(' '));
    assert.match(bad.stderr, /--crashed.*--failed/, args.join(' '));
  }
  assert.strictEqual(readSuiteRuns(root, { story: '42' }).length, 1);
});

test('SuiteLine_ReasonIsCheckedAsItIsStored (AC3)', () => {
  const reasonOf = (line) => line.split('did not run: ')[1];
  // Cut in the middle of "password", which would leave the word "pass" in the log.
  const cut = `${'x'.repeat(95)} password is not set`;
  assert.throws(() => suiteLine({ suite: 'e2e', seconds: 1, didNotRun: cut }), /\breason\b.*\bpass/i);
  assert.throws(() => suiteLine({ suite: 'e2e', seconds: 1, didNotRun: 'pa\u0007ss there' }), /\breason\b.*\bpass/i);
  // The same reason is stored the same whatever the run took, and progress.js cuts nothing more off.
  const long = `the "lab" service is stopped ${'y'.repeat(300)}`;
  const [quick, slow] = [1, 123456.789].map((seconds) => suiteLine({ suite: 's'.repeat(60), seconds, didNotRun: long }));
  assert.strictEqual(reasonOf(quick), reasonOf(slow));
  assert.match(reasonOf(quick), /^the 'lab' service is stopped y+$/);
  assert.ok(slow.length <= 200, `${slow.length} characters`);
});

test('LatestPerSuite_NamesAreTheSameInAnyCase (AC4)', () => {
  const run = (suite, result) => ({ suite, result, seconds: 1 });
  assert.deepStrictEqual(latestPerSuite([run('E2E', 'did-not-run'), run('e2e', 'passed')]), [run('e2e', 'passed')]);
});

test('SuiteRuns_StoryRunInAFeatureAndABadListLeaveTheNamesAlone (AC1)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skipped-story-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const list = (text) => {
    const file = path.join(root, 'list.txt');
    fs.writeFileSync(file, text);
    return file;
  };
  const record = (...args) => spawnSync(process.execPath, [SCRIPT, 'record', '--root', root, '--feature', '1', '--suite', 'unit',
    '--seconds', '1', ...args], { encoding: 'utf8' });
  const counted = (skipped) => ['--passed', '1', '--failed', '0', '--skipped', String(skipped)];
  const folder = path.join(root, 'tasks', 'features', '1');
  const read = (name) => fs.readFileSync(path.join(folder, name), 'utf8');
  assert.strictEqual(record(...counted(1), '--skipped-here', list('Feature_Level: no links here\n')).status, 0);
  const [names, log] = [read('skipped-here.md'), read('progress.log')];

  assert.strictEqual(record('--story', '201', ...counted(0)).status, 0);
  assert.strictEqual(read('skipped-here.md'), names, 'a story-level run clears nothing');

  const logged = read('progress.log');
  const bad = record(...counted(1), '--skipped-here', list('a line with no reason\n'));
  assert.strictEqual(bad.status, 2, bad.stderr);
  assert.deepStrictEqual([read('skipped-here.md'), read('progress.log')], [names, logged], 'a bad list records nothing');
  assert.notStrictEqual(logged, log, 'companion: the story-level run was recorded');
});

test('SuiteRuns_SkippedHereHoldsTheLatestRunOfEachSuite (AC1, AC5)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skipped-here-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Records one run of a suite, then says which of the named tests the file holds.
  const record = (suite, skipped, result = ['--passed', '1', '--failed', '0', '--skipped', skipped ? '1' : '0']) => {
    const list = path.join(root, 'list.txt');
    if (skipped) fs.writeFileSync(list, `${skipped}: this machine cannot make links\n`);
    const r = spawnSync(process.execPath, [SCRIPT, 'record', '--root', root, '--feature', '1', '--suite', suite, '--seconds', '1',
      ...result, ...(skipped ? ['--skipped-here', list] : [])], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const file = path.join(root, 'tasks', 'features', '1', 'skipped-here.md');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    return ['Unit_First', 'Integration_One', 'Unit_Second'].filter((name) => text.includes(name));
  };
  record('unit', 'Unit_First');
  assert.deepStrictEqual(record('integration', 'Integration_One'), ['Unit_First', 'Integration_One']);
  assert.deepStrictEqual(record('unit', 'Unit_Second'), ['Integration_One', 'Unit_Second'], 'a new run replaces its own suite only');
  // An agent that gives only counts says nothing about the names.
  const onlyCounts = ['--passed', '1', '--failed', '0', '--skipped', '1'];
  assert.deepStrictEqual(record('unit', null, onlyCounts), ['Integration_One', 'Unit_Second'], 'skips with no names keep those on file');
  assert.deepStrictEqual(record('unit'), ['Integration_One'], 'a run with no skip clears its own suite only');
  assert.deepStrictEqual(record('integration', null, ['--did-not-run', 'the service is stopped']), [], 'so does a suite that did not run');
});

// Story #6jFMG2jhrRmmHXr2.
test('SuiteRuns_LeftToCiRecordsTheCheck (AC1)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-ci-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = (...args) => spawnSync(process.execPath, [SCRIPT, 'record', '--root', root, '--feature', '1', '--suite', 'e2e',
    '--seconds', '1', ...args], { encoding: 'utf8' });
  const r = record('--ci', 'Test & Lint (Node 20)');
  assert.strictEqual(r.status, 0, r.stderr);
  const expected = [{ suite: 'e2e', seconds: 1, result: 'ci', check: 'Test & Lint (Node 20)' }];
  assert.deepStrictEqual(readSuiteRuns(root, { feature: '1' }), expected);

  for (const [what, args] of Object.entries({
    'with counts': ['--ci', 'E2E', '--passed', '1', '--failed', '0', '--skipped', '0'],
    'with did not run': ['--ci', 'E2E', '--did-not-run', 'no service'],
    'an empty check name': ['--ci', ''],
  })) assert.strictEqual(record(...args).status, 2, what);
  assert.deepStrictEqual(readSuiteRuns(root, { feature: '1' }), expected, 'a refused record writes nothing');
});
