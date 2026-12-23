'use strict';
// `ci-checks.js wait`: the whole wait of "Following CI" for one check. The clock and the sleep are fake, so
// no test waits; `gh` and get-pr-checks.sh are stubs that read their answers from files.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'ci-checks.js');
const STATE = path.join(__dirname, '..', 'bin', 'feature-state.js');
const { wait } = require(SCRIPT);

const MINUTE = 60 * 1000;
const OTHER = 'a'.repeat(40);
const GREEN = '[{"name":"E2E","state":"pass"}]';
const PENDING = '[{"name":"E2E","state":"pending"}]';

const GH = `#!/usr/bin/env bash
dir="$(dirname "$0")/.."
echo head >>"$dir/calls"
if [ "$(cat "$dir/head")" = FAIL ]; then echo "HTTP 502 Bad Gateway" >&2; exit 1; fi
cat "$dir/head"
`;
const CHECKS = `#!/usr/bin/env bash
dir="$(dirname "$0")/.."
echo checks >>"$dir/calls"
if [ "$(cat "$dir/checks")" = FAIL ]; then echo "HTTP 503 Service Unavailable" >&2; exit 1; fi
if [ -n "$2" ]; then echo "Tests: 1 passed, 1 total"; else cat "$dir/checks"; fi
`;

// A home folder with a Feature 900, a work folder with one commit, and the two stubs.
function setup(t, { checks = GREEN, platform = 'github' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-wait-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (rel, text, mode) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, mode ? { mode } : undefined);
    return file;
  };
  const git = (...args) => spawnSync('git', ['-C', path.join(home, 'work'), '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).stdout.trim();
  fs.mkdirSync(path.join(home, 'work'));
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const pushed = git('rev-parse', 'HEAD');
  write('head', pushed);
  write('checks', checks);
  write('calls', '');
  write('bin/gh', GH, 0o755);
  write('platform/get-pr-checks.sh', CHECKS, 0o755);
  write('.claude/.harness-manifest.json', JSON.stringify({ codePlatform: platform }));
  write('tasks/features/900/feature-state.md', 'feature: 900\nplan-approved: yes\nphase: shipping\n');
  const before = process.env.PATH;
  process.env.PATH = `${path.join(home, 'bin')}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  const options = { pr: '7', check: 'E2E', work: path.join(home, 'work'), root: home, 'platform-dir': path.join(home, 'platform') };
  const beat = path.join(home, 'tasks', 'features', '900', 'heartbeat');
  return { home, write, pushed, options, beat, calls: () => fs.readFileSync(path.join(home, 'calls'), 'utf8').split('\n').filter(Boolean) };
}

// A clock that moves only when slept on; `onSleep` changes the stubs between looks.
function clock(start = Date.parse('2026-12-01T10:00:00Z'), onSleep = () => {}) {
  let at = start;
  const slept = [];
  return {
    slept,
    passed: () => at - start,
    now: () => at,
    sleep: (ms) => { at += ms; slept.push(ms); onSleep(slept.length); },
  };
}

test('Wait_FirstLookIsAfterThePrShowsThePushedCommit', (t) => {
  const s = setup(t);
  s.write('head', OTHER);
  const c = clock(undefined, (n) => { if (n === 2) s.write('head', s.pushed); });
  assert.equal(wait(s.options, c).answer, 'passed');
  assert.deepStrictEqual(s.calls().slice(0, 4), ['head', 'head', 'head', 'checks']);
});

test('Wait_ACheckOfAnotherCommitDoesNotCount', (t) => {
  const s = setup(t);
  s.write('head', OTHER);
  assert.throws(() => wait(s.options, clock()), new RegExp(`does not show ${s.pushed} as its head`));
  assert.ok(s.calls().includes('head'), 'companion: the head was asked');
  assert.ok(!s.calls().includes('checks'), 'no check is read for another commit');
  // The head moves while the run waits: the green check that follows is the other commit's.
  s.write('head', s.pushed);
  s.write('checks', PENDING);
  const c = clock(undefined, () => { s.write('head', OTHER); s.write('checks', GREEN); });
  assert.throws(() => wait(s.options, c), /head is now a{40}, not the pushed commit/);
});

test('Wait_AFailedLookIsTriedOnceMoreThenSaysWhy', (t) => {
  const s = setup(t, { checks: 'FAIL' });
  assert.throws(() => wait(s.options, clock()), /get-pr-checks\.sh failed: HTTP 503/);
  assert.equal(s.calls().filter((x) => x === 'checks').length, 2);
  s.write('head', 'FAIL');
  s.write('calls', '');
  assert.throws(() => wait(s.options, clock()), /the PR's head could not be read: HTTP 502/);
  assert.deepStrictEqual(s.calls(), ['head', 'head']);
  // One failure and then an answer is an answer.
  s.write('head', s.pushed);
  const c = clock(undefined, () => s.write('checks', GREEN));
  assert.equal(wait(s.options, c).answer, 'passed');
});

test('Wait_MissingIsWaitedForTenMinutesFromWhenNothingIsPending', (t) => {
  const s = setup(t, { checks: '[]' });
  const c = clock();
  assert.equal(wait(s.options, c).answer, 'missing');
  assert.equal(c.passed(), 10 * MINUTE);
  // Five minutes of another check pending do not count towards the ten.
  s.write('checks', '[{"name":"Lint","state":"pending"}]');
  const later = clock(undefined, (n) => { if (n === 5) s.write('checks', '[]'); });
  assert.equal(wait(s.options, later).answer, 'missing');
  assert.equal(later.passed(), 15 * MINUTE);
});

test('Wait_LooksOnceAMinuteUpToTheLimit', (t) => {
  const s = setup(t, { checks: PENDING });
  const c = clock();
  assert.equal(wait({ ...s.options, limit: '600' }, c).answer, 'waiting');
  assert.deepStrictEqual(c.slept, Array(10).fill(MINUTE));
  const unset = clock();
  wait(s.options, unset);
  assert.equal(unset.passed(), 60 * MINUTE, 'the limit is 60 minutes when none is given');
});

test('Wait_AFeatureWaiting35MinutesIsStillLive', (t) => {
  const s = setup(t, { checks: PENDING });
  const start = Date.now() - 35 * MINUTE;
  const ts = new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z');
  s.write('tasks/features/900/progress.log', `[harness] ts=${ts} feature=900 event=ci-waiting phase=shipping detail="e2e; E2E"\n`);
  s.write('tasks/features/900/claim.md', `session: A\nclaimed: ${ts}\n`);
  const state = (...args) => spawnSync(process.execPath, [STATE, ...args, '--feature', '900', '--root', s.home], { encoding: 'utf8' }).stdout;
  assert.match(state('live'), /^idle 900: 35m/, 'companion: without a heartbeat it is idle');

  const old = new Date(start);
  const stale = [];
  const c = clock(start, (n) => {
    if (Date.now() - fs.statSync(s.beat).mtimeMs > 5 * MINUTE) stale.push(n);
    fs.utimesSync(s.beat, old, old);
  });
  wait({ ...s.options, feature: '900', limit: String(35 * 60) }, c);
  assert.equal(c.slept.length, 35);
  assert.deepStrictEqual(stale, [], 'every look refreshes the heartbeat');
  fs.utimesSync(s.beat, new Date(), new Date());
  assert.match(state('live'), /^live 900: idle 0m/);
  assert.match(state('claim', '--session', 'B'), /^busy 900: session A, last activity 0m ago/);
});

test('Wait_AStandaloneRunWritesNoHeartbeat', (t) => {
  const s = setup(t);
  assert.equal(wait(s.options, clock()).answer, 'passed');
  assert.ok(!fs.existsSync(s.beat));
  assert.throws(() => wait({ ...s.options, feature: '901' }, clock()), /no Feature folder/);
});

test('Wait_AzureReposAsksAzForTheHead', (t) => {
  const s = setup(t, { platform: 'azure-repos' });
  // Answers only the one call that asks for the PR's source commit, with the line ending az prints on Windows.
  s.write('bin/az', `#!/usr/bin/env bash
[ "$*" = "repos pr show --id 7 --query lastMergeSourceCommit.commitId -o tsv" ] || { echo "unexpected: $*" >&2; exit 1; }
printf '%s\\r\\n' "$(cat "$(dirname "$0")/../head")"
`, 0o755);
  assert.equal(wait(s.options, clock()).answer, 'passed');
  assert.ok(!s.calls().includes('head'), 'gh is not asked');
});

test('Wait_CommandPrintsOneAnswer', (t) => {
  const s = setup(t);
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, 'wait', ...args], { encoding: 'utf8' });
  const r = run('--pr', '7', '--check', 'E2E', '--work', s.options.work, '--root', s.home, '--feature', '900',
    '--platform-dir', s.options['platform-dir']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'passed\n');
  assert.match(r.stderr, /read in the log: 1 passed/);
  assert.ok(fs.existsSync(s.beat));
  assert.equal(run('--pr', '7', '--check', 'E2E').status, 2, 'no --work');
  s.write('.claude/.harness-manifest.json', '{}');
  const none = run('--pr', '7', '--check', 'E2E', '--work', s.options.work, '--root', s.home, '--platform-dir', s.options['platform-dir']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /codePlatform/);
});
