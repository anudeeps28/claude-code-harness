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
});

test('LatestPerSuite_LastFeatureLevelRecordWins (AC3)', () => {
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
