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

const SCRIPT = path.join(__dirname, '..', 'bin', 'pr-gate.js');
const WORKTREE = path.join(__dirname, '..', 'bin', 'worktree.js');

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
// #90 is open and #91 is closed.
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

function run(s) {
  const r = spawnSync(process.execPath, [SCRIPT, '--feature', '1', '--root', s.root, '--tracker-dir', s.tracker], { encoding: 'utf8' });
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
