// Tests for skills/implement/bin/pr-gate.js (F6 #60): no Feature PR while a criterion is not met,
// partly met, or proven by a test that stayed green when its line was broken — unless it needs a
// person, or is deferred to a tracker item that exists, is open, and is linked from the PR body.
// Evidence is checked for shape: raw values are refused and never echoed back.
// The gate also checks the Feature worktree against origin, so every fixture names a small real one.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, git, commit, originRepo, advanceMain } = require('./origin-repo.js');
const { stubEnv, pathDirs, withPath } = require('./gitleaks-stub.js');

const SCRIPT = path.join(__dirname, '..', 'bin', 'pr-gate.js');
const WORKTREE = path.join(__dirname, '..', 'bin', 'worktree.js');
const SUITE_RUNS = path.join(__dirname, '..', 'bin', 'suite-runs.js');

// One up-to-date Feature worktree for every test that does not move main.
let shared;
const upToDate = () => (shared = shared || originRepo());

const STRATEGY = (n) => [
  '**Acceptance criteria and their proofs:**',
  ...Array.from({ length: n }, (_, i) => [
    `${i + 1}. Criterion ${i + 1} holds`,
    `   - Proof: unit — test C${i + 1}`,
    '   - Seen by: the test output',
    '   - Would lie if: the assertion is removed',
  ]).flat(),
  '',
].join('\n');

// Feature 1 with stories 201 (two criteria) and 202 (one), both committed, plus a fake tracker in which
// #90 is open and #91 is closed. One whole-suite run is recorded: a Feature with none has no PR.
function setup({ gate, body = '', stories = 'committed', feature, repo = upToDate() } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
  const fdir = path.join(root, 'tasks', 'features', '1');
  fs.mkdirSync(fdir, { recursive: true });
  fs.writeFileSync(path.join(fdir, 'feature-state.md'), [
    '# Feature state — 1', '', 'feature: 1', 'base: main', `feature-branch: ${BRANCH}`, `feature-worktree: ${repo.wt}`, '', '## Stories', '',
    `story 201: status=${stories} title=Orders`, 'story 202: status=committed title=Status', '',
  ].join('\n'));
  // Each story's criteria live in its "## Story #<sid>" section of the Feature plan (F73 round 2: there
  // is no per-story test-strategy.md to fall back on).
  fs.writeFileSync(path.join(fdir, 'plan.md'), [
    '## Story order', '1. 201 then 202', '',
    '## Story #201 — Orders', '', STRATEGY(2),
    '## Story #202 — Status', '', STRATEGY(1),
  ].join('\n'));
  if (feature) fs.writeFileSync(path.join(fdir, 'test-strategy.md'), STRATEGY(feature));
  if (gate !== undefined) fs.writeFileSync(path.join(fdir, 'prove-it.md'), `# Prove it — Feature 1\n\n## Gate\n\n${gate.join('\n')}\n`);
  fs.writeFileSync(path.join(fdir, 'pr-body.md'), body);
  const suite = spawnSync(process.execPath, [SUITE_RUNS, 'record', '--root', root, '--feature', '1', '--suite', 'unit',
    '--seconds', '1', '--passed', '1', '--failed', '0', '--skipped', '0'], { encoding: 'utf8' });
  assert.equal(suite.status, 0, suite.stderr);
  const tracker = path.join(root, 'tracker');
  fs.mkdirSync(tracker);
  fs.writeFileSync(path.join(tracker, 'get-issue.sh'), [
    'case "$1" in',
    '  90) echo "# Task #90: rounding"; echo "**State:** OPEN";;',
    '  91) echo "# Task #91: old"; echo "**State:** CLOSED";;',
    '  *) echo "no such item" >&2; exit 1;;',
    'esac', '',
  ].join('\n'));
  return { root, tracker };
}

function run(s, env = process.env) {
  const r = spawnSync(process.execPath, [SCRIPT, '--feature', '1', '--root', s.root, '--tracker-dir', s.tracker], { encoding: 'utf8', env });
  return { code: r.status, out: r.stdout + r.stderr };
}

const ALL_MET = ['- 201.1: met; broke: red', '- 201.2: met; broke: red', '- 202.1: met; broke: red'];

test('Gate_EveryCriterionMetAndBrokeRed_Opens', () => {
  const r = run(setup({ gate: ALL_MET }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^gate: open$/m);
});

test('Gate_TestStayedGreenWhenItsLineWasBroken_ProofLies_Closed', () => {
  const r = run(setup({ gate: ['- 201.1: met; broke: green — test C1', ALL_MET[1], ALL_MET[2]] }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: 201\.1 \("Criterion 1 holds"\): its test stayed green when the line that makes it true was changed; the proof lies$/m);
  assert.match(r.out, /^gate: closed, 1 to fix$/m);
});

test('Gate_NotMetWithNoDeferral_SaysWhichCriterionAndWhy', () => {
  const r = run(setup({ gate: [ALL_MET[0], '- 201.2: not-met — the export has no header row', ALL_MET[2]] }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: 201\.2 \("Criterion 2 holds"\) is not met: the export has no header row$/m);
});

test('Gate_PartlyMet_Closed', () => {
  const r = run(setup({ gate: [ALL_MET[0], ALL_MET[1], '- 202.1: partly'] }));
  assert.equal(r.code, 1);
  assert.match(r.out, /202\.1 .* is only partly met/);
});

test('Gate_CriterionMissingFromProveIt_Closed', () => {
  const r = run(setup({ gate: [ALL_MET[0], ALL_MET[1]] }));
  assert.equal(r.code, 1);
  assert.match(r.out, /^refused: 202\.1 .* has no line in prove-it\.md's Gate list$/m);
});

test('Gate_NeedsPerson_PassesAndIsListed', () => {
  const r = run(setup({ gate: [ALL_MET[0], ALL_MET[1], '- 202.1: needs-person — sign-off from finance'] }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^needs-person: 202\.1$/m);
});

test('Gate_DeferredToAnOpenLinkedItem_Passes', () => {
  const r = run(setup({ gate: [ALL_MET[0], '- 201.2: deferred #90', ALL_MET[2]], body: 'Deferred: rounding — #90\n' }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^deferred: 201\.2 → #90$/m);
});

test('Gate_DeferralNotLinkedFromThePR_Closed', () => {
  const r = run(setup({ gate: [ALL_MET[0], '- 201.2: deferred #90', ALL_MET[2]], body: 'nothing here\n' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /deferred to #90, but pr-body\.md does not link it/);
});

test('Gate_DeferralToAMissingOrClosedItem_Closed', () => {
  const missing = run(setup({ gate: [ALL_MET[0], '- 201.2: deferred #99', ALL_MET[2]], body: '#99' }));
  assert.match(missing.out, /deferred to #99, which does not exist/);
  const closed = run(setup({ gate: [ALL_MET[0], '- 201.2: deferred #91', ALL_MET[2]], body: '#91' }));
  assert.match(closed.out, /deferred to #91, which is closed/);
  const none = run(setup({ gate: [ALL_MET[0], '- 201.2: deferred', ALL_MET[2]] }));
  assert.match(none.out, /deferred with no tracker item; a deferral is an item, not a note/);
});

test('Gate_FeatureLevelCriteriaAreGatedToo', () => {
  const r = run(setup({ gate: ALL_MET, feature: 1 }));
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: F\.1 .* has no line/);
});

test('Gate_CommittedStoriesCriteriaAreRead', () => {
  const missing = run(setup({ gate: [ALL_MET[0], ALL_MET[2]] }));
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /^refused: 201\.2 \("Criterion 2 holds"\) has no line in prove-it\.md's Gate list$/m, 'a committed story\'s criteria are gated');
  assert.doesNotMatch(missing.out, /not (merged|committed)/, 'a committed story is finished');
  const all = run(setup({ gate: ALL_MET }));
  assert.equal(all.code, 0, all.out);
  assert.match(all.out, /^gate: open$/m);
  // An old state file still says status=merged: that is not a finished story.
  const old = run(setup({ gate: ALL_MET, stories: 'merged' }));
  assert.equal(old.code, 1, old.out);
  assert.match(old.out, /story 201 is merged, not committed/, 'a story left at status=merged is refused, not counted as done');
  assert.doesNotMatch(old.out, /^gate: open$/m);
});

test('Gate_AStoryNotCommitted_Closed', () => {
  const r = run(setup({ gate: ALL_MET, stories: 'stuck' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /story 201 is stuck, not committed/);
});

test('Gate_NoProveIt_Closed', () => {
  const r = run(setup({}));
  assert.equal(r.code, 1);
  assert.match(r.out, /no prove-it\.md: Prove it has not run/);
});

test('Gate_RawEvidence_RefusedWithoutEchoingTheValue', () => {
  // Made-up values, assembled so this file holds no literal personal data.
  const email = ['pat', 'example.com'].join('@');
  const row = ['{"member"', ' "Pat Doe"}'].join(':');
  const s = setup({ gate: ALL_MET });
  fs.appendFileSync(path.join(s.root, 'tasks', 'features', '1', 'prove-it.md'), `\nObserved: ${email}\n${row}\nrows: 3, status: 200\n`);
  const r = run(s);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: prove-it\.md:\d+ holds an email address; record its shape only/m);
  assert.match(r.out, /^refused: prove-it\.md:\d+ holds a field with its value/m);
  assert.ok(!r.out.includes(email) && !r.out.includes('Pat Doe'), 'the value itself is never printed');
  assert.doesNotMatch(r.out, /rows: 3/, 'counts and status codes are shape, and fine');
});

test('Gate_CriteriaFromTheFeaturePlanSections', () => {
  const plan = (s, text) => fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'plan.md'), text);
  const sections = (a, b) => ['## Story order', '1. 201 then 202', '', '## Story #201 — Orders', '', STRATEGY(a), '## Story #202 — Status', '', STRATEGY(b)].join('\n');
  // The criteria live only in the Feature plan sections; no per-story strategy files exist.
  const fresh = (gate) => setup({ gate });

  const notMet = fresh([ALL_MET[0], ALL_MET[1], '- 202.1: not-met — no status column']);
  plan(notMet, sections(2, 1));
  const r = run(notMet);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: 202\.1 \("Criterion 1 holds"\) is not met: no status column$/m);

  const allMet = fresh(ALL_MET);
  plan(allMet, sections(2, 1));
  const ok = run(allMet);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^gate: open$/m);

  // Companion: a criterion in the plan with no gate line is refused, so the sections really are read.
  plan(allMet, sections(3, 1));
  const missing = run(allMet);
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /201\.3/);
});

test('Gate_StorySectionWithNoCriteriaList_Refused', () => {
  const s = setup({ gate: ALL_MET });
  fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'plan.md'), [
    '## Story #201 — Orders', '', STRATEGY(2),
    '## Story #202 — Status', '', '**Files:**', '- a.js', '',
  ].join('\n'));
  const r = run(s);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: no criteria for story 202$/m);
  assert.doesNotMatch(r.out, /for 201/, 'companion: the story with criteria is not refused');
});

test('Gate_CommittedStoryWithNoSectionInTheFeaturePlan_RefusedByName_NoFallback', () => {
  const s = setup({ gate: ALL_MET });
  // Story 202 is committed but the plan has no "## Story #202" section. An old per-story strategy
  // file, which would have supplied its criteria before, is not read any more.
  fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'plan.md'), ['## Story #201 — Orders', '', STRATEGY(2)].join('\n'));
  fs.mkdirSync(path.join(s.root, 'tasks', 'stories', '202'), { recursive: true });
  fs.writeFileSync(path.join(s.root, 'tasks', 'stories', '202', 'test-strategy.md'), STRATEGY(1));
  const r = run(s);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: story 202 is committed but the Feature plan has no "## Story #202" section$/m);
  assert.doesNotMatch(r.out, /201/, 'companion: the story that has its section is not named');
  assert.doesNotMatch(r.out, /^gate: open$/m);
});

test('Gate_BehindMain_Closed (AC4)', () => {
  const repo = originRepo();
  commit(repo.wt, { 'a.txt': 'a\n' }, 'story one');
  const s = setup({ gate: ALL_MET, repo });
  assert.equal(run(s).code, 0, 'companion: up to date, the gate is open');

  advanceMain(repo, { 'b.txt': 'b\n' }); // after the last fetch: origin/main here is old

  const behind = run(s);
  assert.equal(behind.code, 1, behind.out);
  assert.match(behind.out, /^refused: the branch is 1 behind main$/m);
  assert.match(behind.out, /^gate: closed, 1 to fix$/m);

  const caught = spawnSync(process.execPath, [WORKTREE, 'catch-up', '--path', repo.wt, '--branch', BRANCH, '--base', 'main', '--feature', '1', '--root', s.root], { encoding: 'utf8' });
  assert.equal(caught.status, 0, caught.stdout + caught.stderr);
  const due = run(s);
  assert.equal(due.code, 1, due.out);
  assert.match(due.out, /^refused: the checks after merging main have not passed \(recheck: due\)$/m);
  const cleared = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'feature-state.js'), 'set', '--root', s.root, '--feature', '1', 'recheck=done'], { encoding: 'utf8' });
  assert.equal(cleared.status, 0, cleared.stderr);
  const open = run(s);
  assert.equal(open.code, 0, open.out);
  assert.match(open.out, /^gate: open$/m);

  // An origin that cannot be fetched, with an old origin/main that still says 0 behind.
  git(repo.wt, 'remote', 'set-url', 'origin', path.join(repo.root, 'gone.git'));
  assert.match(run(s).out, /^refused: cannot tell whether the branch is behind$/m);
});

test('Gate_CannotTell_Closed (AC4)', () => {
  const { behindProblem } = require(SCRIPT);
  const cannot = 'cannot tell whether the branch is behind';
  assert.equal(behindProblem(null, 'main'), cannot, 'no Feature worktree');
  assert.equal(behindProblem({ status: 1, stdout: '' }, 'main'), cannot, 'the fetch failed');
  assert.equal(behindProblem({ status: null, stdout: '' }, 'main'), cannot, 'the command did not run');
  assert.equal(behindProblem({ status: 0, stdout: '' }, 'main'), cannot, 'no count printed');
  assert.equal(behindProblem({ status: 0, stdout: 'behind: 0\n' }, 'main'), null, 'companion: 0 behind is no problem');
});

test('Gate_NoWorktreeOrBranchInTheState_CannotTell (AC4)', () => {
  for (const key of ['feature-worktree', 'feature-branch']) {
    const s = setup({ gate: ALL_MET });
    const file = path.join(s.root, 'tasks', 'features', '1', 'feature-state.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(new RegExp(`^${key}: .*\\n`, 'm'), ''));
    const r = run(s);
    assert.equal(r.code, 1, `no ${key}: ${r.out}`);
    assert.match(r.out, /^refused: cannot tell whether the branch is behind$/m);
  }
});

test('Gate_OpenRedTestOrUnlinkedItem_Closed (AC5)', () => {
  const s = setup({ gate: ALL_MET });
  const script = (name, ...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', name), ...args], { encoding: 'utf8' });
  const red = (command, ...args) => script('red-tests.js', command, '--feature', '1', '--root', s.root, ...args);
  const ok = (r) => assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  ok(red('record', '--test', 'Old_Rounding', '--level', 'unit', '--failure', 'assertion', '--alone', 'fail', '--main', 'fail', '--own', 'no'));

  const open = run(s);
  assert.strictEqual(open.code, 1, open.out);
  assert.match(open.out, /^refused: .*Old_Rounding/m);

  const option = (id, recommended) => ({ id, label: id, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'p', skipIf: 's', recommended });
  const entry = path.join(s.root, 'question.json');
  const question = { id: 'pause-1', text: '`Old_Rounding` is broken on main. What now?', options: [option('item', true), option('fix', false)] };
  fs.writeFileSync(entry, JSON.stringify(question));
  const added = script('questions.js', 'add', '--root', s.root, '--feature', '1', entry);
  assert.strictEqual(added.status, 0, added.stderr);
  ok(script('questions.js', 'answer', '--root', s.root, '--feature', '1', '--question', 'pause-1', '--option', 'item'));
  ok(red('settle', '--test', 'Old_Rounding', '--item', '90', '--answered', 'pause-1'));

  const unlinked = run(s);
  assert.strictEqual(unlinked.code, 1, unlinked.out);
  assert.match(unlinked.out, /^refused: .*Old_Rounding.*#90|^refused: .*#90.*Old_Rounding/m);

  // A mention of the item is not the test's own line in the report's section.
  const body = (text) => fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'pr-body.md'), text);
  const HEADING = '## Red tests this change did not cause';
  for (const text of [
    'Old_Rounding is not from this change: #90\n',
    `${HEADING}\n\nNone.\n\n## Decisions made on your behalf\n\n- Old_Rounding: already-broken; #90\n`,
    `${HEADING}\n\n- Other_Test: already-broken; alone fail, main fail; #90\n`,
    `${HEADING}\n\n- Old_Rounding: already-broken; alone fail, main fail; #900\n`,
  ]) {
    body(text);
    const mention = run(s);
    assert.strictEqual(mention.code, 1, `${text}\n${mention.out}`);
  }

  const report = () => {
    const r = script('run-report.js', '--feature', '1', '--root', s.root);
    ok(r);
    return r.stdout;
  };
  body(report());
  const linked = run(s);
  assert.strictEqual(linked.code, 0, linked.out);
  assert.match(linked.out, /^gate: open$/m);

  // A later repair commit keeps the person's item, and the report's line still holds both.
  ok(red('settle', '--test', 'Old_Rounding', '--commit', 'abc1234'));
  body(report());
  assert.strictEqual(run(s).code, 0, run(s).out);

  fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'red-tests.json'), '{ half');
  const corrupt = run(s);
  assert.strictEqual(corrupt.code, 1, corrupt.out);
  assert.match(corrupt.out, /^refused: .*red-tests\.json/m);
});

// A Feature whose gate is open but for what the test records: suite runs, and red tests settled as item #90.
function redFeature() {
  const s = setup({ gate: ALL_MET });
  const script = (name, ...args) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', name), ...args], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };
  const feature = ['--root', s.root, '--feature', '1'];
  const record = (suite, ...result) => script('suite-runs.js', 'record', ...feature, '--suite', suite, '--seconds', '1', ...result);
  const failed = (suite, n) => record(suite, '--passed', '0', '--failed', String(n), '--skipped', '0');
  const passed = (suite) => record(suite, '--passed', '3', '--failed', '0', '--skipped', '0');
  const red = (command, ...args) => script('red-tests.js', command, ...feature, ...args);
  // A test broken on main that the person chose to keep as item #90, linked in the PR body.
  const settleAsItem = (name, level, failure = 'assertion') => {
    red('record', '--test', name, '--level', level, '--failure', failure, '--alone', 'fail', '--main', 'fail', '--own', 'no');
    const option = (id, recommended) => ({ id, label: id, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'p', skipIf: 's', recommended });
    const entry = path.join(s.root, `${name}.json`);
    fs.writeFileSync(entry, JSON.stringify({ id: `q-${name}`, text: `\`${name}\` is broken on main. What now?`, options: [option('item', true), option('fix', false)] }));
    script('questions.js', 'add', ...feature, entry);
    script('questions.js', 'answer', ...feature, '--question', `q-${name}`, '--option', 'item');
    red('settle', '--test', name, '--item', '90', '--answered', `q-${name}`);
    fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'pr-body.md'), script('run-report.js', ...feature));
  };
  return { ...s, record, failed, passed, red, settleAsItem };
}

const assertClosedOn = (s, line) => {
  const r = run(s);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, line);
  assert.doesNotMatch(r.out, /^gate: open$/m);
};
const assertOpen = (s) => {
  const r = run(s);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /^gate: open$/m);
};

test('Gate_LatestRunOfASuiteIsRed_Closed (#6j2VR4rpGGvvPPgR)', () => {
  const s = redFeature();
  s.failed('e2e', 2);
  assertClosedOn(s, /^refused: suite e2e is red: its latest run recorded 2 failed.*sort.*repair.*run it again/m);
  s.passed('E2E');
  assertOpen(s);

  for (const suite of ['lint', 'build']) {
    s.record(suite, '--build-failed');
    assertClosedOn(s, new RegExp(`^refused: suite ${suite} is red: its latest run recorded build failed.*repair.*run it again`, 'm'));
    s.passed(suite);
  }
  s.record('integration', '--no-tests');
  assertOpen(s);
});

test('Gate_RedOnlyByTestsAPersonSettledAsItems_Opens (#6j2VR4rpGGvvPPgR)', () => {
  const s = redFeature();
  s.settleAsItem('Old_Rounding', 'unit');
  s.failed('unit', 1);
  assertOpen(s);

  s.failed('unit', 2);
  assertClosedOn(s, /^refused: suite unit is red: its latest run recorded 2 failed/m);
  s.record('unit', '--build-failed');
  assertClosedOn(s, /^refused: suite unit is red: its latest run recorded build failed/m);

  // One settled test cannot be the failure of two suites of its kind.
  s.failed('unit', 1);
  s.failed('unit-api', 1);
  assertClosedOn(s, /^refused: suite unit-api is red/m);
  s.passed('unit-api');
  assertOpen(s);

  // A unit test says nothing about a suite of another kind.
  s.failed('e2e', 1);
  assertClosedOn(s, /^refused: suite e2e is red/m);
});

test('Gate_SettledTestThatWasLaterRepaired_DoesNotExcuseARedSuite (#6j2VR4rpGGvvPPgR)', () => {
  const s = redFeature();
  s.settleAsItem('Old_Rounding', 'unit');
  s.failed('unit', 1);
  assertOpen(s);
  s.red('settle', '--test', 'Old_Rounding', '--commit', 'abc1234');
  assertClosedOn(s, /^refused: suite unit is red/m);
});

test('Gate_SettledSlowTest_DoesNotExcuseAFailedOne (#6j2VR4rpGGvvPPgR)', () => {
  const s = redFeature();
  s.settleAsItem('Old_Slow', 'unit', 'slow');
  s.failed('unit', 1);
  assertClosedOn(s, /^refused: suite unit is red: its latest run recorded 1 failed/m);
  // Companion: a settled test that does fail still excuses its one failure.
  s.settleAsItem('Old_Rounding', 'unit');
  assertOpen(s);
});

test('Gate_SettledIntegrationTestWithNoIntegrationSuite_CountsTowardUnit (#6j2VR4rpGGvvPPgR)', () => {
  const s = redFeature();
  s.settleAsItem('Old_Export', 'integration');
  s.failed('unit', 1);
  assertOpen(s);

  // Each settled test is counted once, not once for each red unit suite.
  s.failed('unit-api', 1);
  assertClosedOn(s, /^refused: suite unit-api is red/m);
  s.passed('unit-api');
  s.failed('unit', 2);
  assertClosedOn(s, /^refused: suite unit is red: its latest run recorded 2 failed/m);

  // With an integration suite on record, the integration test belongs to that suite.
  s.failed('unit', 1);
  s.passed('integration');
  assertClosedOn(s, /^refused: suite unit is red/m);
});

test('Gate_CrashedSuite_NeverExcused (#6j2VR4rpGGvvPPgR.5)', () => {
  const s = redFeature();
  s.settleAsItem('Old_Rounding', 'unit');
  s.record('unit', '--passed', '3', '--failed', '1', '--skipped', '0', '--crashed');
  assertClosedOn(s, /^refused: suite unit is red: its latest run recorded 1 failed and crashed/m);
  s.failed('unit', 1);
  assertOpen(s);
});

// Story #6jFMG2cWmqMpqv92.
test('Gate_AddedStoryNotInThePr_Closed (AC4)', () => {
  const s = setup({ gate: [...ALL_MET, '- 204.1: met; broke: red'] });
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  fs.appendFileSync(path.join(fdir, 'feature-state.md'), 'story 204: status=committed title=Round to cents added=Old_Rounding\n');
  fs.appendFileSync(path.join(fdir, 'plan.md'), `\n## Story #204 — Round to cents\n\n${STRATEGY(1)}`);
  const body = (text) => fs.writeFileSync(path.join(fdir, 'pr-body.md'), text);

  // Only the story's own line, under the heading, with the test it repairs, lists it. The run table's row
  // and a decisions line carry the id too.
  const HEADING = '## Stories added to this Feature';
  const line = '- #204 Round to cents: repairs Old_Rounding; points 3; commit abc1234';
  for (const text of [
    '| #204 Round to cents | committed |\n\n## Decisions made on your behalf\n\n- #204: took the recommended option\n',
    `${HEADING}\n\n- #2045 Round to cents: repairs Old_Rounding; points 3; commit abc1234\n`,
    `${HEADING}\n\n- #204 Round to cents: repairs Old_Rounding_More; points 3; commit abc1234\n`,
    `${HEADING}\n\nNone.\n\n## Decisions made on your behalf\n\n${line}\n`,
    `${line}\n`,
  ]) {
    body(text);
    const closed = run(s);
    assert.strictEqual(closed.code, 1, `${text}\n${closed.out}`);
    assert.match(closed.out, /^refused: .*\b204\b.*pr-body\.md/m);
    assert.match(closed.out, /^gate: closed, 1 to fix$/m);
  }

  // What run-report.js prints lists it, with CRLF line ends too.
  const report = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'run-report.js'), '--feature', '1', '--root', s.root], { encoding: 'utf8' });
  assert.strictEqual(report.status, 0, report.stderr);
  body(report.stdout.replace(/\n/g, '\r\n'));
  const open = run(s);
  assert.strictEqual(open.code, 0, open.out);
  assert.match(open.out, /^gate: open$/m);
});

// Story #6j2VR4rpGGvvPPgR: say "did not run", never "passed".
const REASON = 'made-up-tool is not installed';
const ran = (suite) => ({ suite, seconds: 3, result: 'passed', passed: 3, failed: 0, skipped: 0 });
const notRun = (suite, reason = REASON) => ({ suite, seconds: 1, result: 'did-not-run', reason });
const notRunLine = (suite, reason = REASON) => `- ${suite}: did not run: ${reason}`;
const didNotRunQuestion = (suite, answer, extra = {}) => ({
  id: 'pause-1', kind: 'did-not-run', suite, reason: REASON, text: `${suite} cannot run. What now?`,
  options: [
    { id: 'install', label: 'Install the tool', recommended: false },
    { id: 'open-pr', label: 'Open the PR saying it did not run', recommended: true },
  ].map((o) => ({ ...o, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'p', skipIf: 's' })),
  answer, ...extra,
});
const yes = (suite, reason = REASON) => [didNotRunQuestion(suite, 'open-pr', { reason })];
const problemsOf = (...args) => require(SCRIPT).testProblems(...args);
// A problem that names the suite itself, not one whose name only starts with it.
const names = (problems, suite) => problems.some((p) => new RegExp(`(?<![\\w-])${suite}(?![\\w-])`).test(p));

test('TestProblems_OmittedCalledPassedOrNoneRecorded (AC2)', () => {
  const suites = [ran('unit'), notRun('e2e')];
  const body = (...lines) => ['## Tests', '', '- unit: 3 passed, 0 failed, 0 skipped (3s)', ...lines, ''].join('\n');
  const withReason = (reason) => problemsOf([ran('unit'), notRun('e2e', reason)], yes('e2e', reason), body(notRunLine('e2e', reason)), []);
  const right = body(notRunLine('e2e'));
  assert.deepStrictEqual(problemsOf(suites, yes('e2e'), right, []), [], 'the right line, and the unit line says passed');
  assert.deepStrictEqual(problemsOf(suites, yes('e2e'), right.replace(/\n/g, '\r\n'), []), [], 'CRLF line ends');

  assert.ok(problemsOf([], [], right, []).length > 0, 'no suite run recorded at all');
  for (const [what, text] of Object.entries({
    'the suite is left out': body(),
    'there is no PR body': null,
    'its line has no reason': body('- e2e: did not run'),
    'passed on its own line': body(`${notRunLine('e2e')} (passed last week)`),
    'pass on its own line': body(`${notRunLine('e2e')}; expected to pass`),
    'another reason than the recorded one': body(notRunLine('e2e', 'the service is stopped')),
    'the recorded reason with more after it': body(`${notRunLine('e2e')} today`),
    'the line under another heading': `${body()}\n## Decisions made on your behalf\n\n${notRunLine('e2e')}\n`,
    'a second line says passed': body(notRunLine('e2e'), '- e2e: passed'),
    'a second line says passes': body(notRunLine('e2e'), 'e2e passes on CI'),
    'a second line says PASSED': body(notRunLine('e2e'), '- e2e: PASSED'),
    'only the longer-named suite has a line': body(notRunLine('e2e-mobile')),
  })) {
    const found = problemsOf(suites, yes('e2e'), text, []);
    assert.ok(names(found, 'e2e'), `${what}: ${JSON.stringify(found)}`);
  }
  // An older log may hold such a reason: its line still cannot say the word.
  for (const reason of ['it passed on the other machine', 'nothing to sign in with, so no pass']) {
    assert.ok(names(withReason(reason), 'e2e'), reason);
  }
  assert.deepStrictEqual(withReason('the database password is not set'), [], '"password" is not the word "pass"');

  // `e2e` is the start of `e2e-mobile`, which is another suite.
  const both = [ran('e2e-mobile'), notRun('e2e')];
  assert.deepStrictEqual(problemsOf(both, yes('e2e'), body(notRunLine('e2e'), '- e2e-mobile: 4 passed, 0 failed, 0 skipped (9s)'), []), []);

  // A suite that did not run and later ran needs no line and no question.
  assert.deepStrictEqual(problemsOf([notRun('e2e'), ran('e2e')], [], body('- e2e: 3 passed, 0 failed, 0 skipped (3s)'), []), []);
});

test('TestProblems_OnlyTheOpenPrAnswerIsAYes (AC3)', () => {
  const suites = [notRun('e2e')];
  const body = `## Tests\n\n${notRunLine('e2e')}\n`;
  for (const [what, questions] of Object.entries({
    'never asked': [],
    'unanswered, open-pr only recommended': [didNotRunQuestion('e2e', null)],
    'another option': [didNotRunQuestion('e2e', 'install')],
    'free text that waits': [didNotRunQuestion('e2e', { custom: 'wait, I will install it' })],
    'free text that says yes': [didNotRunQuestion('e2e', { custom: 'yes, open the PR' })],
    'free text that is the option id': [didNotRunQuestion('e2e', { custom: 'open-pr' })],
    'a question of another kind': [didNotRunQuestion('e2e', 'open-pr', { kind: 'main-changed' })],
    'the question of another suite': yes('integration'),
    'the question of a longer-named suite': yes('e2e-mobile'),
  })) {
    const found = problemsOf(suites, questions, body, []);
    assert.ok(names(found, 'e2e'), `${what}: ${JSON.stringify(found)}`);
  }
  assert.deepStrictEqual(problemsOf(suites, yes('e2e'), body, []), [], 'the open-pr answer is the yes');
  assert.deepStrictEqual(problemsOf(suites, yes('E2E'), body, []), [], 'the suite name in any case');
});

test('TestProblems_AnOldYesDoesNotCountForEver (AC3)', () => {
  const suites = [notRun('e2e')];
  const body = `## Tests\n\n${notRunLine('e2e')}\n`;
  for (const [what, questions] of Object.entries({
    'a yes for another reason': yes('e2e', 'the service is stopped'),
    'a yes that names no reason': [didNotRunQuestion('e2e', 'open-pr', { reason: undefined })],
    'a later question not yet answered': [...yes('e2e'), didNotRunQuestion('e2e', null, { id: 'pause-2' })],
    'a later question answered wait': [...yes('e2e'), didNotRunQuestion('e2e', { custom: 'wait' }, { id: 'pause-2' })],
  })) {
    const found = problemsOf(suites, questions, body, []);
    assert.ok(names(found, 'e2e'), `${what}: ${JSON.stringify(found)}`);
  }
  const later = [didNotRunQuestion('e2e', null), ...yes('e2e'), ...yes('integration', 'something else')];
  assert.deepStrictEqual(problemsOf(suites, later, body, []), [], 'the last question of this suite is the one');
});

test('TestProblems_SuiteKindsAndUnit (AC4)', () => {
  const criterion = (proof) => [{ ref: '201.1', status: 'met', proof }];
  const found = (suites, proof) => {
    const missed = suites.filter((s) => s.result === 'did-not-run').map((s) => s.suite);
    const body = `## Tests\n\n${missed.map((s) => notRunLine(s)).join('\n')}\n`;
    const questions = missed.map((s) => didNotRunQuestion(s, 'open-pr', { id: `q-${s}` }));
    return problemsOf(suites, questions, body, criterion(proof)).filter((p) => p.includes('201.1'));
  };
  for (const [what, suites, proof] of [
    ['unit', [notRun('unit')], 'unit'],
    ['a suite recorded in capitals', [notRun('E2E')], 'e2e'],
    ['a second e2e suite is the only one', [notRun('e2e-mobile')], 'e2e'],
    ['no suite of the kind ran', [notRun('e2e'), notRun('e2e-mobile')], 'ui-automation'],
    ['the main suite did not run, a second one did', [notRun('e2e'), ran('E2E-Mobile')], 'e2e'],
    ['the main suite did not run, a second one failed', [notRun('E2E'), ran('e2e-smoke', 'failed')], 'e2e'],
  ]) assert.strictEqual(found(suites, proof).length, 1, what);
  for (const [what, suites, proof] of [
    ['no main suite on record, one of the kind ran', [notRun('e2e-mobile'), ran('E2E-Smoke')], 'e2e'],
    ['the main suite of the kind ran', [ran('integration'), notRun('integration-db')], 'integration'],
  ]) assert.deepStrictEqual(found(suites, proof), [], what);
});

test('TestProblems_MetCriterionProvenOnlyByIt (AC4)', () => {
  const criterion = (proof, status = 'met') => [{ ref: '201.1', status, proof }];
  const found = (suite, criteria) => problemsOf([ran('unit'), notRun(suite)], yes(suite), `## Tests\n\n${notRunLine(suite)}\n`, criteria);
  for (const [proof, suite] of [['e2e', 'e2e'], ['ui-automation', 'e2e'], ['integration', 'integration']]) {
    const problems = found(suite, criterion(proof));
    assert.strictEqual(problems.length, 1, `${proof}: ${JSON.stringify(problems)}`);
    assert.match(problems[0], /201\.1/, proof);
    assert.deepStrictEqual(found(suite, criterion(proof, 'needs-person')), [], `${proof}: needs-person is right`);
  }
  assert.deepStrictEqual(found('e2e', criterion('unit')), [], 'a unit proof ran');
  assert.match(problemsOf([notRun('unit')], yes('unit'), `## Tests\n\n${notRunLine('unit')}\n`, criterion('unit'))[0], /201\.1/, 'a unit proof that did not run');
  assert.deepStrictEqual(found('e2e', criterion('integration')), [], 'the integration suite is not the one that did not run');
});

// The connection: the gate reads the recorded runs, the questions file, the PR body and each proof kind.
test('Gate_DidNotRunWithoutAYes_Closed (AC3)', () => {
  const s = setup({ gate: ALL_MET });
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  const script = (name, ...args) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', name), ...args, '--root', s.root, '--feature', '1'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  };
  script('suite-runs.js', 'record', '--suite', 'e2e', '--seconds', '1', '--did-not-run', REASON);
  const entry = path.join(s.root, 'question.json');
  fs.writeFileSync(entry, JSON.stringify(didNotRunQuestion('e2e', null)));
  script('questions.js', 'add', entry);
  script('questions.js', 'answer', '--question', 'pause-1', '--custom', 'wait, I will install it');
  // The body holds what run-report.js prints.
  const report = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'run-report.js'), '--feature', '1', '--root', s.root], { encoding: 'utf8' });
  assert.strictEqual(report.status, 0, report.stderr);
  fs.writeFileSync(path.join(fdir, 'pr-body.md'), report.stdout);

  const closed = run(s);
  assert.strictEqual(closed.code, 1, closed.out);
  assert.match(closed.out, /^refused: .*\be2e\b/m);

  script('questions.js', 'answer', '--question', 'pause-1', '--option', 'open-pr');
  const open = run(s);
  assert.strictEqual(open.code, 0, open.out);
  assert.match(open.out, /^gate: open$/m);

  // The same yes does not make a criterion proven only by that suite met.
  const plan = path.join(fdir, 'plan.md');
  fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace('Proof: unit', 'Proof: e2e'));
  const met = run(s);
  assert.strictEqual(met.code, 1, met.out);
  assert.match(met.out, /^refused: .*201\.1/m);
  fs.writeFileSync(path.join(fdir, 'prove-it.md'), `## Gate\n\n- 201.1: needs-person\n${ALL_MET.slice(1).join('\n')}\n`);
  assert.strictEqual(run(s).code, 0, run(s).out);
});

// Story #6jFMG2jhrRmmHXr2: a suite left to CI. Criterion 201.1 is proven by e2e, which only CI can run.
const CHECK = 'E2E';
const ciFile = (on) => `name: CI\non: ${on}\njobs:\n  e2e:\n    name: ${CHECK}\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run test:e2e\n`;
const CI_LINE = `- e2e: not run here, CI runs it: ${CHECK}`;
const WAITS = ['- 201.1: waits-for-ci', ALL_MET[1], ALL_MET[2]];
const testsBody = (...lines) => ['## Tests', '', '- unit: 1 passed, 0 failed, 0 skipped (1s)', ...lines, ''].join('\n');

// A Feature whose e2e suite is left to CI. `on` is the CI file's trigger in the Feature branch; null is no file.
function leftToCi({ on = 'pull_request', gate = WAITS, body = testsBody(CI_LINE), owed = `e2e = ${CHECK}` } = {}) {
  const repo = originRepo();
  if (on !== null) {
    fs.mkdirSync(path.join(repo.wt, '.github', 'workflows'), { recursive: true });
    commit(repo.wt, { '.github/workflows/ci.yml': ciFile(on) }, 'ci');
  }
  const s = setup({ gate, body, repo });
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  const edit = (name, from, to) => fs.writeFileSync(path.join(fdir, name), fs.readFileSync(path.join(fdir, name), 'utf8').replace(from, to));
  edit('plan.md', 'Proof: unit', 'Proof: e2e');
  if (owed) edit('feature-state.md', 'base: main', `base: main\nci-owed: ${owed}`);
  const record = (...args) => {
    const r = spawnSync(process.execPath, [SUITE_RUNS, 'record', '--root', s.root, '--feature', '1', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  record('--suite', 'e2e', '--seconds', '1', '--ci', CHECK);
  return { ...s, record };
}

test('Gate_LeftToCiWithoutAJob_Closed (AC1)', () => {
  for (const [what, on] of [['no CI file', null], ['a job that runs only on push', 'push']]) {
    const closed = run(leftToCi({ on }));
    assert.equal(closed.code, 1, `${what}: ${closed.out}`);
    assert.match(closed.out, /^refused: .*\be2e\b/m, what);
  }
  // The branch filter is read against the Feature's base, main.
  const onBranches = (name) => run(leftToCi({ on: `\n  pull_request:\n    branches: [${name}]` }));
  assert.equal(onBranches('release').code, 1, 'a job for PRs into another branch');
  assert.equal(onBranches('main').code, 0, onBranches('main').out);
  const open = run(leftToCi());
  assert.equal(open.code, 0, open.out);
  assert.match(open.out, /^waits-for-ci: 201\.1$/m);
  assert.match(open.out, /^gate: open$/m);
});

test('Gate_WaitsForCiOnlyForASuiteCiOwes (AC1, AC2)', () => {
  const unit = run(leftToCi({ gate: [WAITS[0], '- 201.2: waits-for-ci', ALL_MET[2]] }));
  assert.equal(unit.code, 1, unit.out);
  assert.match(unit.out, /^refused: .*201\.2.*(ci-owed|CI)/m, 'a unit proof does not wait for the e2e suite');
  assert.doesNotMatch(unit.out, /refused: .*201\.1/, 'companion: the e2e proof may wait');

  const met = run(leftToCi({ gate: ALL_MET }));
  assert.equal(met.code, 1, met.out);
  assert.match(met.out, /^refused: .*201\.1/m, 'proven only by a suite that has not run: not met');

  const unowed = run(leftToCi({ owed: null }));
  assert.equal(unowed.code, 1, unowed.out);
  assert.match(unowed.out, /^refused: .*201\.1.*(ci-owed|CI)/m, 'no ci-owed line, so nothing to wait for');
});

test('Gate_LeftToCiIsNeverCalledPassedAndOtherSuitesKeepTheirRules (AC1)', () => {
  assert.equal(run(leftToCi()).code, 0, 'companion: the right body is open');
  for (const [what, body] of Object.entries({
    'the suite is called passed': testsBody('- e2e: 3 passed, 0 failed, 0 skipped (3s)'),
    'passed on its line': testsBody(`${CI_LINE} (passed here before)`),
    'a second line says passed': testsBody(CI_LINE, '- e2e: passed'),
    'the line is left out': testsBody(),
    'another check is named': testsBody('- e2e: not run here, CI runs it: Build'),
  })) {
    const r = run(leftToCi({ body }));
    assert.equal(r.code, 1, `${what}: ${r.out}`);
    assert.match(r.out, /^refused: .*\be2e\b/m, what);
  }
  const uncovered = run(leftToCi({ owed: 'e2e = Nightly', body: testsBody('- e2e: not run here, CI runs it: Nightly') }));
  assert.equal(uncovered.code, 1, uncovered.out);
  assert.match(uncovered.out, /^refused: .*Nightly/m, 'a check that nothing covers');

  const other = leftToCi({ body: testsBody(CI_LINE, '- integration: did not run: made-up-tool is not installed') });
  other.record('--suite', 'integration', '--seconds', '1', '--did-not-run', 'made-up-tool is not installed');
  const r = run(other);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: suite integration did not run/m);
  assert.doesNotMatch(r.out, /suite e2e did not run/, 'the suite left to CI needs no did-not-run question');
});

test('Gate_PassedInCiIsOnlyTheReportsOwnLine (AC2)', () => {
  const passed = `- e2e: passed in CI: ${CHECK}`;
  const early = run(leftToCi({ body: testsBody(passed) }));
  assert.equal(early.code, 1, early.out);
  assert.match(early.out, /^refused: .*\be2e\b/m, 'called passed before CI passed');

  const s = leftToCi({ gate: ALL_MET, body: testsBody(passed) });
  const progress = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'progress.js'), '--root', s.root, '--feature', '1', '-',
    'ci-result', 'testing', `e2e; passed; ${CHECK}`], { encoding: 'utf8' });
  assert.equal(progress.status, 0, progress.stderr);
  const open = run(s);
  assert.equal(open.code, 0, open.out);
  assert.match(open.out, /^gate: open$/m, 'CI passed: the criterion is met and the report line is accepted');

  const body = (line) => fs.writeFileSync(path.join(s.root, 'tasks', 'features', '1', 'pr-body.md'), testsBody(line));
  for (const line of ['- e2e: passed in CI: Build', `${passed} and here`, '- e2e: passed', CI_LINE]) {
    body(line);
    const r = run(s);
    assert.equal(r.code, 1, `${line}: ${r.out}`);
    assert.match(r.out, /^refused: .*\be2e\b/m, line);
  }
});

// The PR body is published, so it is scanned too: it holds reasons taken from tools' own error text.
test('Gate_PrBodyHoldsAKey_ClosedAndTheValueNeverShown', () => {
  const r = run(setup({ gate: ALL_MET, body: 'Summary\n\ndid not run: PLANTED-FIND\n' }), stubEnv());
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: pr-body\.md:3 holds a password or key \(gitleaks kind generic-api-key\); take it out$/m);
  assert.doesNotMatch(r.out, /PLANTED-FIND/);
});

test('Gate_PrBodyNotScanned_Said', { skip: process.platform === 'win32' ? 'the PATH here is built with a symlink' : false }, () => {
  const only = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-path-'));
  for (const tool of ['git', 'bash']) fs.symlinkSync(pathDirs().map((d) => path.join(d, tool)).find((p) => fs.existsSync(p)), path.join(only, tool));
  const missing = run(setup({ gate: ALL_MET }), withPath([only]));
  assert.equal(missing.code, 0, missing.out);
  assert.match(missing.out, /^not scanned for passwords: gitleaks is not installed \(pr-body\.md\)$/m);
  const failed = run(setup({ gate: ALL_MET }), stubEnv('errline'));
  assert.equal(failed.code, 0, failed.out);
  assert.match(failed.out, /^not scanned for passwords: gitleaks failed: .*bad revision.* \(pr-body\.md\)$/m);
});

// GitHub refuses a longer PR body, and only after the push.
const GITHUB_LIMIT = 65536;
// A body of that many characters. The rocket is one character and two UTF-16 units.
const bodyOf = (n) => `${'\u{1F680} '.repeat(100)}${'word '.repeat(n / 5)}`.slice(0, n + 100);

test('Gate_PrBodyOverGitHubsLimit_Closed_AtTheLimitOpen', () => {
  assert.strictEqual([...bodyOf(GITHUB_LIMIT)].length, GITHUB_LIMIT);
  const at = run(setup({ gate: ALL_MET, body: bodyOf(GITHUB_LIMIT) }));
  assert.strictEqual(at.code, 0, at.out);
  const over = run(setup({ gate: ALL_MET, body: `${bodyOf(GITHUB_LIMIT)}x` }));
  assert.strictEqual(over.code, 1, over.out);
  assert.match(over.out, /^refused: pr-body\.md is 65537 characters.*\b65536\b/m);
  assert.match(over.out, /^gate: closed, 1 to fix$/m);
});

// A report too long for a PR body keeps every part the gate reads back, word for word.
test('Gate_ShortenedReport_KeepsTheProtectedParts_AndIsAccepted', () => {
  const s = redFeature();
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  fs.writeFileSync(path.join(fdir, 'prove-it.md'), `## Gate\n\n${[...ALL_MET, '- 204.1: met; broke: red'].join('\n')}\n`);
  fs.appendFileSync(path.join(fdir, 'feature-state.md'), `story 204: status=committed title=Round \`to\` ${'cents '.repeat(200)}added=Old_Rounding\n`);
  fs.appendFileSync(path.join(fdir, 'plan.md'), `\n## Story #204 — Round to cents\n\n${STRATEGY(1)}`);
  s.passed('unit');
  s.settleAsItem(`Old_${'Rounding'.repeat(20)}`, 'unit');
  const body = () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'run-report.js'), '--feature', '1', '--root', s.root], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    fs.writeFileSync(path.join(fdir, 'pr-body.md'), r.stdout);
    return r.stdout;
  };
  const before = body();
  const log = Array.from({ length: 100 }, (_, i) => `- [plan-gate] Q${i} ${'long question '.repeat(100)}→ yes\n`);
  fs.writeFileSync(path.join(fdir, 'decisions-log.md'), log.join(''));
  const after = body();
  assert.match(after, /…/);
  assert.ok([...after].length <= 45000, `${[...after].length}`);
  assert.ok(after.startsWith(before.slice(0, before.indexOf('## Decisions made on your behalf'))), 'table, tests, added stories and red tests are unchanged');
  const r = run(s);
  assert.strictEqual(r.code, 0, r.out);
});

// Story #6jG5GQg448pJxmJ2: a later pull request of a Feature.

test('the proofs of this pull request only (AC6)', () => {
  const s = setup({ gate: ['- 202.1: met; broke: red'] });
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  const proveIt = (lines) => fs.writeFileSync(path.join(fdir, 'prove-it.md'), `# Prove it\n\nafter-pr: #7\n\n## Gate\n\n${lines.join('\n')}\n`);
  proveIt(['- 202.1: met; broke: red']);
  const state = path.join(fdir, 'feature-state.md');
  // 201 went out in the first pull request. So did 203, a repair story, which this body does not list.
  fs.writeFileSync(state, `${fs.readFileSync(state, 'utf8').replace('title=Orders', 'title=Orders merged=7')
  }story 203: status=committed title=Repair merged=7 added=Old_Rounding\n`);
  fs.appendFileSync(path.join(fdir, 'plan.md'), `\n## Story #203 — Repair\n\n${STRATEGY(1)}`);
  // The first pull request's review status is still there.
  fs.mkdirSync(path.join(fdir, 'review'));
  fs.writeFileSync(path.join(fdir, 'review', 'status.log'), 'evaluator DONE\nsecurity DONE\n');
  const open = run(s);
  assert.equal(open.code, 0, open.out);
  assert.match(open.out, /^gate: open$/m);

  // With the new story's proof taken away, the old status proves nothing.
  proveIt(ALL_MET.slice(0, 2));
  const closed = run(s);
  assert.equal(closed.code, 1, closed.out);
  assert.match(closed.out, /^refused: 202\.1 \("Criterion 1 holds"\) has no line in prove-it\.md's Gate list$/m);
  assert.match(closed.out, /^gate: closed, 1 to fix$/m);
});

test('a proof from before the last merged pull request is refused (AC6)', () => {
  const s = setup({ gate: ['- F.1: met; broke: red'], feature: 1 });
  const fdir = path.join(s.root, 'tasks', 'features', '1');
  const state = path.join(fdir, 'feature-state.md');
  // 201 went out in PR #7 and 202 in PR #8. What is left to prove is the Feature's own criterion.
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8')
    .replace('title=Orders', 'title=Orders merged=7').replace('title=Status', 'title=Status merged=8'));
  const proveIt = (mark) => fs.writeFileSync(path.join(fdir, 'prove-it.md'), `# Prove it\n\n${mark}## Gate\n\n- F.1: met; broke: red\n`);

  for (const old of ['', 'after-pr: #7\n\n']) {
    proveIt(old);
    const r = run(s);
    assert.equal(r.code, 1, `${JSON.stringify(old)}: ${r.out}`);
    assert.match(r.out, /^refused: prove-it\.md was not written after PR #8 was merged/m);
  }
  proveIt('after-pr: #8\n\n');
  assert.equal(run(s).code, 0, run(s).out);
});
