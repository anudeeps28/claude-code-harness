// Tests for skills/implement/bin/feature-state.js (F4 #43, #45, #46): a Feature's story graph and
// its state file, tasks/features/<fid>/feature-state.md — the order stories run in, which one is
// next, what --resume does, and the stuck-story rule.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'feature-state.js');
const { readState } = require(SCRIPT);

function home(stories) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-'));
  fs.writeFileSync(path.join(dir, 'stories.json'), JSON.stringify(stories));
  return dir;
}

function run(dir, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args, '--root', dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

const AB = [
  { id: '201', title: 'Add the orders table', state: 'OPEN', blockers: [] },
  { id: '202', title: 'Show orders on the page', state: 'OPEN', blockers: ['201'] },
];

function init(dir, extra = []) {
  return run(dir, 'init', '--feature', '123', '--title', 'Orders page', '--stories', path.join(dir, 'stories.json'),
    '--repo-name', 'shop', ...extra);
}

test('Init_WritesStateWithBranchesAndSiblingWorktrees', () => {
  const dir = home(AB);
  const r = init(dir);
  assert.equal(r.code, 0, r.out);
  const s = readState(dir, '123');
  assert.equal(s.header['feature-branch'], 'feature/123-orders-page');
  assert.equal(s.header['feature-worktree'], path.join(path.dirname(dir), 'shop-f123'));
  assert.equal(s.header['plan-approved'], 'no');
  assert.deepEqual(s.stories.map((x) => x.id), ['201', '202']);
  const b = s.stories[1];
  assert.equal(b.status, 'pending');
  assert.equal(b.blockers, '201');
});

test('Init_HasNoStoryCapOrStoryBranches', () => {
  // AC5 of #79: one story at a time on the Feature branch, so no cap, no agent limit, and no
  // per-story branch or worktree in the state file.
  const dir = home(AB);
  assert.equal(init(dir, ['--story-cap', '3']).code, 0);
  const s = readState(dir, '123');
  assert.equal(s.header['feature-branch'], 'feature/123-orders-page', 'companion: the Feature branch is still recorded');
  assert.equal(s.stories.length, 2, 'companion: both stories are there');
  assert.equal(s.header['story-cap'], undefined, 'no story-cap');
  assert.equal(s.header['agent-limit'], undefined, 'no agent-limit');
  for (const st of s.stories) {
    assert.equal(st.branch, undefined, `story ${st.id} has no branch`);
    assert.equal(st.worktree, undefined, `story ${st.id} has no worktree`);
  }
  const raw = fs.readFileSync(path.join(dir, 'tasks', 'features', '123', 'feature-state.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.doesNotMatch(raw, /story-cap|agent-limit|story\/\d|-s20\d/, 'nothing in the file names a story branch or a story worktree');
});

test('Init_OrdersStoriesByDependencyNotByListOrder', () => {
  const dir = home([AB[1], AB[0]]);
  const r = init(dir);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readState(dir, '123').stories.map((x) => x.id), ['201', '202']);
  assert.match(r.out, /^1\. #201 Add the orders table$/m);
  assert.match(r.out, /^2\. #202 Show orders on the page \(after #201\)$/m);
});

test('Init_Cycle_StopsNamingTheChain', () => {
  const dir = home([
    { id: '1', title: 'a', state: 'OPEN', blockers: ['3'] },
    { id: '2', title: 'b', state: 'OPEN', blockers: ['1'] },
    { id: '3', title: 'c', state: 'OPEN', blockers: ['2'] },
  ]);
  const r = init(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /dependency cycle: #\d+ → #\d+ → #\d+ → #\d+/);
  assert.equal(fs.existsSync(path.join(dir, 'tasks', 'features', '123', 'feature-state.md')), false);
});

test('Init_BlockerOutsideTheFeature_IsRejected', () => {
  const dir = home([{ id: '1', title: 'a', state: 'OPEN', blockers: ['99'] }]);
  const r = init(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /#1 is blocked by #99, which is not a story of this Feature/);
});

test('Init_ClosedStory_IsSkipped', () => {
  const dir = home([{ ...AB[0], state: 'CLOSED' }, AB[1]]);
  assert.equal(init(dir).code, 0);
  assert.equal(readState(dir, '123').stories[0].status, 'skipped');
  assert.match(run(dir, 'next', '--feature', '123').out, /^story 202$/m);
});

test('Init_MoreThanEightStories_Warns', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1), title: `s${i}`, state: 'OPEN', blockers: [] }));
  const r = init(home(many));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^warning: 9 stories; above 8, consider splitting into two Features/m);
});

test('Init_ExistingState_IsNotOverwritten', () => {
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed');
  const r = init(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /already exists.*--resume/);
  assert.equal(readState(dir, '123').stories[0].status, 'committed');
});

test('Next_BlockedStoryWaitsUntilItsBlockerIsCommitted', () => {
  const dir = home(AB);
  init(dir);
  assert.match(run(dir, 'next', '--feature', '123').out, /^story 201$/m);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=running');
  assert.match(run(dir, 'next', '--feature', '123').out, /^running 201$/m, 'one story at a time, and 202 is blocked anyway');
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed');
  assert.match(run(dir, 'next', '--feature', '123').out, /^story 202$/m);
  run(dir, 'set', '--feature', '123', '--story', '202', 'status=committed');
  assert.match(run(dir, 'next', '--feature', '123').out, /^done$/m);
});

test('Set_RejectsUnknownStatusAndUnknownStory', () => {
  const dir = home(AB);
  init(dir);
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', 'status=finished').code, 1);
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '999', 'status=committed').code, 1);
});

test('Set_HeaderField', () => {
  const dir = home(AB);
  init(dir);
  forceApproved(dir);
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes', 'setup: approved first');
  assert.equal(run(dir, 'set', '--feature', '123', 'plan-approved=no', 'phase=planning').code, 0);
  const s = readState(dir, '123');
  assert.equal(s.header['plan-approved'], 'no', 'a real write: yes became no');
  assert.equal(s.header.phase, 'planning');
});

// The plan is approved only through `approve` (A3): `set` may not write plan-approved=yes.
test('Set_PlanApprovedYes_RefusedNothingWritten (A3)', () => {
  const dir = home(AB);
  init(dir);
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  const before = fs.readFileSync(file, 'utf8');
  for (const args of [['plan-approved=yes'], ['phase=coding', 'plan-approved=yes'], ['plan-approved=yes', 'phase=coding']]) {
    const r = run(dir, 'set', '--feature', '123', ...args);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /approve/, 'the message names approve');
    assert.equal(fs.readFileSync(file, 'utf8'), before, `${args.join(' ')} changed the state`);
  }
  assert.equal(run(dir, 'set', '--feature', '123', 'plan-approved=no').code, 0, 'companion: plan-approved=no stays allowed');
});

// Test setup only: an approved Feature without going through approve.
// `phase` is coding unless the test names another (planning: approved but still at phase planning).
function forceApproved(dir, fid = '123', phase = 'coding') {
  const file = path.join(dir, 'tasks', 'features', fid, 'feature-state.md');
  const text = fs.readFileSync(file, 'utf8').replace(/^plan-approved: .*$/m, 'plan-approved: yes').replace(/^phase: .*$/m, `phase: ${phase}`);
  fs.writeFileSync(file, text);
}

test('Set_ValueCannotForgeALine', () => {
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'reason=bad\nstory 202: status=committed');
  run(dir, 'set', '--feature', '123', '--story', '201', 'title=Orders status=committed');
  const s = readState(dir, '123');
  assert.equal(s.stories[1].status, 'pending', 'a value cannot add a line');
  assert.equal(s.stories[0].status, 'pending', 'a value cannot set another field on its own line');
});

test('Stuck_HoldsDependentsAndLetsIndependentStoriesFinish', () => {
  const dir = home([
    { id: '1', title: 'a', state: 'OPEN', blockers: [] },
    { id: '2', title: 'b', state: 'OPEN', blockers: ['1'] },
    { id: '3', title: 'c', state: 'OPEN', blockers: ['2'] },
    { id: '4', title: 'd', state: 'OPEN', blockers: [] },
  ]);
  init(dir);
  const r = run(dir, 'stuck', '--feature', '123', '--story', '1', '--reason', 'tests red after merge');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^needs-person: 1$/m, 'only the stuck story needs a person');
  assert.match(r.out, /^held: 2 3$/m, 'the held dependents are on their own line');
  assert.doesNotMatch(r.out, /worktree kept/, 'there is no per-story worktree to keep');
  const s = readState(dir, '123');
  assert.deepEqual(s.stories.map((x) => x.status), ['stuck', 'held', 'held', 'pending']);
  assert.equal(s.stories[0].reason, 'tests red after merge');
  assert.match(run(dir, 'next', '--feature', '123').out, /^story 4$/m, 'the independent story still runs');
  run(dir, 'set', '--feature', '123', '--story', '4', 'status=committed');
  const n = run(dir, 'next', '--feature', '123');
  assert.match(n.out, /^held: stuck #1; waiting on it #2 #3$/m, 'nothing left to run: pause, no PR');
});

// ── F72 #79: resume reads the Feature branch's own commits, in a real git repository ──

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// A real repo on main with the Feature branch checked out; `commits` are made on the Feature branch,
// `onMain` are made on main before it. Returns the repo path and each commit's sha by message.
function featureRepo(commits, onMain = []) {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-git-'));
  git(wt, 'init', '-q', '-b', 'main');
  git(wt, 'config', 'user.email', 'test@example.com');
  git(wt, 'config', 'user.name', 'Test');
  git(wt, 'config', 'core.autocrlf', 'false');
  const shas = {};
  const commit = (msg, i) => {
    fs.writeFileSync(path.join(wt, `f${i}.txt`), `${i}\n`);
    git(wt, 'add', '.');
    git(wt, 'commit', '-q', '-m', msg);
    shas[msg] = git(wt, 'rev-parse', 'HEAD');
  };
  commit('init', 0);
  onMain.forEach((m, i) => commit(m, 100 + i));
  git(wt, 'checkout', '-q', '-b', 'feature/123-orders-page');
  commits.forEach((m, i) => commit(m, i + 1));
  return { wt, shas };
}

const resume = (dir, wt) => run(dir, 'resume', '--feature', '123', '--feature-worktree', wt);

test('Resume_SkipsStoriesWhoseCommitIsOnTheFeatureBranch', () => {
  // AC4 of #79. 201 has its commit although the state lagged (still pending). 202 only has look-alikes:
  // a message that merely mentions it, a longer id, and a commit on main, before the Feature branch.
  const { wt, shas } = featureRepo(
    ['Add the orders table\n\nStory: #201', 'Tidy\n\nStory: #2020', 'Notes about Story: #202 in prose'],
    ['Old work\n\nStory: #202']);
  const dir = home([...AB, { id: '203', title: 'Export orders', state: 'OPEN', blockers: [] }]);
  init(dir);
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  const sha = shas['Add the orders table\n\nStory: #201'];
  assert.ok(sha, 'fixture: the 201 commit exists');
  assert.match(r.out, new RegExp(`^skip 201: committed ${sha.slice(0, 7)}[0-9a-f]*$`, 'm'));
  assert.equal(readState(dir, '123').stories[0].status, 'committed', 'the lagging state is brought up to date');
  assert.doesNotMatch(r.out, /^skip 202/m, 'look-alike messages and a commit on main are not 202\'s commit');
  assert.doesNotMatch(r.out, /^skip 203/m);
  assert.equal(readState(dir, '123').stories[1].status, 'pending');
  assert.match(r.out, /^story 202$/m, 'the next story is handed out');
});

test('Resume_RunningStoryRestartsFromItsSavedStep', () => {
  const { wt } = featureRepo(['Add the orders table\n\nStory: #201']);
  const dir = home([...AB, { id: '203', title: 'Export orders', state: 'OPEN', blockers: [] }]);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed');
  run(dir, 'set', '--feature', '123', '--story', '202', 'status=running', 'step=review');
  let r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^restart 202: from step review$/m);
  run(dir, 'set', '--feature', '123', '--story', '202', 'step=green');
  r = resume(dir, wt);
  assert.match(r.out, /^restart 202: from step green$/m, 'it follows the saved step, whatever it is');
  assert.doesNotMatch(r.out, /^restart 203/m, 'a pending story is not restarted');
  assert.doesNotMatch(r.out, /runner|per-story worktree|recreate/, 'no runner and no per-story worktree');
});

test('Resume_AllCommitted_GoesToTheFeaturePhases', () => {
  const { wt } = featureRepo(['One\n\nStory: #201', 'Two\n\nStory: #202']);
  const dir = home(AB);
  init(dir);
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^skip 201: committed [0-9a-f]{7,40}$/m);
  assert.match(r.out, /^skip 202: committed [0-9a-f]{7,40}$/m);
  assert.match(r.out, /^done$/m, 'nothing left to build: on to the Feature phases');
  assert.deepEqual(readState(dir, '123').stories.map((s) => s.status), ['committed', 'committed']);
});

test('Resume_BaseBranchIsNotMain_StillSkipsTheCommittedStory', () => {
  // A repo whose trunk is "trunk": main..HEAD would make git fail and redo every committed story.
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-trunk-'));
  git(wt, 'init', '-q', '-b', 'trunk');
  git(wt, 'config', 'user.email', 'test@example.com');
  git(wt, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(wt, 'a.txt'), 'a\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-q', '-m', 'init');
  git(wt, 'checkout', '-q', '-b', 'feature/123-orders-page');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'b\n');
  git(wt, 'add', '.');
  git(wt, 'commit', '-q', '-m', 'Add the orders table\n\nStory: #201');
  const sha = git(wt, 'rev-parse', 'HEAD');
  const dir = home(AB);
  assert.equal(init(dir, ['--base', 'trunk']).code, 0);
  assert.equal(readState(dir, '123').header.base, 'trunk', 'the base branch is recorded at init');
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed', `commit=${sha}`);
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^skip 201: committed ${sha.slice(0, 7)}`, 'm'));
  assert.doesNotMatch(r.out, /^redo 201/m);
  assert.equal(readState(dir, '123').stories[0].status, 'committed');
});

// The base is passed to git as an argument, so a value shaped like an option is refused at init.
test('Init_BaseThatLooksLikeAnOption_IsRefused', () => {
  const dir = home(AB);
  const r = init(dir, ['--base', '--all']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /bad branch name for --base: --all/);
  assert.equal(init(dir, ['--base', 'release/2026.11']).code, 0, 'a real branch name with a slash and dots is fine');
});

// A state file written before the base was recorded still resumes against main.
test('Resume_StateWithNoBaseHeader_UsesMain', () => {
  const { wt } = featureRepo(['Add the orders table\n\nStory: #201']);
  const dir = home(AB);
  init(dir);
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^base: main\r?\n/m, ''));
  assert.equal(readState(dir, '123').header.base, undefined, 'the header really has no base now');
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed', 'commit=x');
  const r = resume(dir, wt);
  assert.match(r.out, /^skip 201: committed/m, r.out);
});

test('Resume_CommittedStoryWhoseCommitIsNotOnTheBranch_IsRedoneAndPending', () => {
  const { wt } = featureRepo(['Other work\n\nStory: #999']);
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed', 'commit=deadbeefdeadbeef');
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^redo 201: commit deadbee not on feature\/123-orders-page$/m);
  assert.equal(readState(dir, '123').stories[0].status, 'pending');
});

test('Resume_RunningStoryWithoutStep_ReadsNextFromItsExecutorState', () => {
  const { wt } = featureRepo([]);
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=running');
  const sdir = path.join(dir, 'tasks', 'stories', '201');
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'executor-state.md'), 'run-mode: autonomous\nnext: review\n');
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^restart 201: from step review$/m);
});

test('Resume_RunningStoryWithoutStep_ReadsTheSavedStepFromItsExecutorState', () => {
  // F73 #83: executor-state.md saves `step:` and no longer writes `next:`.
  const { wt } = featureRepo([]);
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=running');
  const sdir = path.join(dir, 'tasks', 'stories', '201');
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'executor-state.md'), 'run-mode: autonomous\nstep: code\nupdated: 2026-11-04T00:00:00Z\n');
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^restart 201: from step code$/m);
});

test('Resume_FeatureWorktreeMissing_WarnsAndTrustsTheStateFile', () => {
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed', 'commit=abc1234');
  const gone = path.join(os.tmpdir(), 'fstate-no-such-worktree');
  const r = resume(dir, gone);
  assert.equal(r.code, 0, r.out);
  const lines = r.out.split('\n');
  assert.equal(lines[0], `warn: no Feature worktree at ${gone}; committed stories are taken from the state file`);
  assert.match(r.out, /^skip 201: committed$/m, 'the committed story is still trusted');
  assert.equal(readState(dir, '123').stories[0].status, 'committed');
});

test('Resume_GateNeverShown_ShowsTheGateAgain', () => {
  const dir = home(AB);
  init(dir);
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^show-gate: the plan gate was never shown/m);
  assert.doesNotMatch(r.out, /^approve:/m, 'a plan nobody saw is never approved by a resume');
  run(dir, 'set', '--feature', '123', 'gate-shown=no');
  assert.match(run(dir, 'resume', '--feature', '123').out, /^show-gate:/m, 'gate-shown=no is the same as absent');
});

test('Resume_PlanningButApproved_NoApproveLine', () => {
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', 'gate-shown=yes');
  forceApproved(dir, '123', 'planning');
  assert.equal(readState(dir, '123').header.phase, 'planning', 'setup: approved yet still at phase planning');
  const r = run(dir, 'resume', '--feature', '123');
  assert.doesNotMatch(r.out, /^approve:/m);
  assert.doesNotMatch(r.out, /^show-gate:/m);
});

test('Resume_GateShownUnapproved_PrintsApproveFirst', () => {
  const dir = home(AB);
  init(dir);
  run(dir, 'set', '--feature', '123', 'gate-shown=yes');
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^approve: the plan was not approved yet; this resume is the approval/m);
  assert.equal(r.out.split('\n')[0].startsWith('approve:'), true, 'approve comes before the story lines');
  forceApproved(dir);
  assert.doesNotMatch(run(dir, 'resume', '--feature', '123').out, /^approve:/m, 'an approved plan prints no approve line');
});

test('Resume_NoState_StopsAndNeverStartsFresh', () => {
  const dir = home(AB);
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no saved state/);
});

test('BadFeatureId_IsRefused', () => {
  const r = run(home(AB), 'next', '--feature', '../etc');
  assert.equal(r.code, 2, r.out);
});

// ── helpers for the one-at-a-time and hung-story tests (F5 #49 parallel tests retired by F72 #78) ──

function initWith(stories, extra = []) {
  const dir = home(stories);
  const r = run(dir, 'init', '--feature', '123', '--title', 'T', '--stories', path.join(dir, 'stories.json'), '--repo-name', 'shop', ...extra);
  assert.equal(r.code, 0, r.out);
  return dir;
}
const indep = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), title: `s${i + 1}`, state: 'OPEN', blockers: [] }));
const started = (out) => [...out.matchAll(/^story (\S+)$/gm)].map((m) => m[1]);

// ── F5 #51: a hung story is restarted once, then stuck ──────────────

function phase(dir, sid, updated) {
  fs.mkdirSync(path.join(dir, 'tasks', 'stories', sid), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', 'stories', sid, 'phase.md'),
    `schemaVersion: 1\nphase: coding\nrole: builder\nupdated: ${updated}\nskill: implement\ndetail: wave 1\n`);
}

test('Hung_FreshStory_IsNotFlagged', () => {
  const dir = initWith([...indep(2), { id: '3', title: 'c', state: 'OPEN', blockers: ['1'] }]);
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=running');
  phase(dir, '1', '2026-10-06T10:00:00Z');
  const r = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:29:00Z');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, '');
});

// hung runs on --resume, when no agent is running: an old phase.md says the session stopped, not
// that a job hung (a crash, a closed laptop and the usage limit all look the same). So it never
// marks a story stuck by itself: the first time it relaunches the step, the second time it asks.
test('Hung_FirstTimeRelaunches_SecondTimeAsks_NeverStuckByItself', () => {
  const dir = initWith([...indep(2), { id: '3', title: 'c', state: 'OPEN', blockers: ['1'] }]);
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=running');
  phase(dir, '1', '2026-10-06T10:00:00Z');
  const first = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:31:00Z');
  assert.match(first.out, /^relaunch 1: no progress 31m \(phase\.md updated 2026-10-06T10:00:00Z\)/m);
  assert.equal(readState(dir, '123').stories[0].status, 'running');
  phase(dir, '1', '2026-10-06T10:40:00Z');
  const second = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T14:00:00Z');
  assert.match(second.out, /^ask 1: step stopped twice with no progress \(200m\)/m, second.out);
  assert.doesNotMatch(second.out, /^(stuck|needs-person|held)\b/m, 'it never marks a story stuck by itself');
  assert.deepEqual(readState(dir, '123').stories.map((s) => s.status), ['running', 'pending', 'pending'],
    'the story is still running and its dependent is not held');
});

test('Hung_OnlyTheStoryInFlight', () => {
  // AC5 of #79: one story runs at a time, so only the running one can hang. Planted look-alikes: a
  // pending story and a committed one both have a stale phase.md and must not be reported.
  const dir = initWith(indep(3));
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=committed');
  run(dir, 'set', '--feature', '123', '--story', '2', 'status=running');
  phase(dir, '1', '2026-10-06T08:00:00Z');
  phase(dir, '2', '2026-10-06T10:00:00Z');
  phase(dir, '3', '2026-10-06T08:00:00Z');
  const r = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:45:00Z');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^relaunch 2: no progress 45m/m, 'the running story is reported');
  assert.doesNotMatch(r.out, /^\S+ [13]:/m, 'the committed and the pending story are not');
  assert.doesNotMatch(r.out, /^restart /m, 'the first hang is a relaunch, not a per-story restart');
  assert.deepEqual(readState(dir, '123').stories.map((s) => s.status), ['committed', 'running', 'pending']);
});

test('Hung_NoPhaseFile_UsesTheStartTime', () => {
  const dir = initWith(indep(1));
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=running', 'started=2026-10-06T09:00:00Z');
  assert.match(run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:00:00Z').out, /^relaunch 1: no progress 60m/m);
});

test('Hung_ANewStep_ClearsTheCounter_TheSameStepTwiceAsks', () => {
  // The counter counts relaunches of the same step only: a story that hung once and then moved on
  // to its next step gets a fresh relaunch, not a question.
  const dir = initWith(indep(1));
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=running', 'step=tests');
  phase(dir, '1', '2026-10-06T10:00:00Z');
  assert.match(run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:31:00Z').out, /^relaunch 1:/m);
  assert.equal(readState(dir, '123').stories[0].hangs, '1', 'companion: the first hang is counted');

  run(dir, 'set', '--feature', '123', '--story', '1', 'step=tests');
  assert.equal(readState(dir, '123').stories[0].hangs, '1', 'the same step set again keeps the count');

  run(dir, 'set', '--feature', '123', '--story', '1', 'step=code');
  assert.equal(readState(dir, '123').stories[0].hangs, undefined, 'a different step clears the count');
  const next = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T10:45:00Z');
  assert.match(next.out, /^relaunch 1:/m, `an old phase.md on the new step relaunches again: ${next.out}`);
  assert.doesNotMatch(next.out, /^ask /m);

  const again = run(dir, 'hung', '--feature', '123', '--now', '2026-10-06T11:15:00Z');
  assert.match(again.out, /^ask 1: /m, `the same step stopping twice is asked about: ${again.out}`);
});

test('ReadState_DropsABadStoryId_AndSaysSo', () => {
  const dir = initWith(indep(1));
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.appendFileSync(file, 'story a..b: status=pending title=x\n');
  const r = run(dir, 'next', '--feature', '123');
  assert.match(r.out, /^warn: dropped story row "a\.\.b": bad id$/m, r.out);
  assert.match(r.out, /^story 1$/m, 'companion: the good row is still read');
});

// ── F72 #78: one story at a time, on the Feature branch ──────────────

test('Next_OneStoryAtATime_EvenWhenIndependent', () => {
  const dir = initWith(indep(3));
  const first = run(dir, 'next', '--feature', '123');
  assert.deepEqual(started(first.out), ['1'], `three independent stories, only the first is handed out: ${first.out}`);
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=running');
  const busy = run(dir, 'next', '--feature', '123');
  assert.match(busy.out, /^running 1$/m, 'while one runs, next names it and starts nothing');
  assert.deepEqual(started(busy.out), [], 'no second story while one is running');
});

test('Next_AfterACommit_HandsOutTheNextPendingStoryInPlanOrder', () => {
  const dir = initWith([...indep(2), { id: '3', title: 'c', state: 'OPEN', blockers: ['1'] }]);
  run(dir, 'set', '--feature', '123', '--story', '1', 'status=committed');
  assert.deepEqual(started(run(dir, 'next', '--feature', '123').out), ['2'], 'committed 1 unblocks 3, but 2 comes first in plan order');
  run(dir, 'set', '--feature', '123', '--story', '2', 'status=committed');
  assert.deepEqual(started(run(dir, 'next', '--feature', '123').out), ['3']);
  run(dir, 'set', '--feature', '123', '--story', '3', 'status=committed');
  assert.match(run(dir, 'next', '--feature', '123').out, /^done$/m);
});

test('Set_CommittedIsAStatus', () => {
  const dir = initWith(AB);
  const r = run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed');
  assert.equal(r.code, 0, r.out);
  assert.equal(readState(dir, '123').stories[0].status, 'committed');
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', 'status=merged').code, 1, 'merged is no longer a status');
});

function progressLog(dir, events) {
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'progress.log'), events.map(([sid, event], i) =>
    `[harness] ts=2026-11-03T10:0${i}:00Z feature=123 story=${sid} event=${event} phase=coding detail="x"`).join('\n') + '\n');
}

test('Sequence_TwoStartedWithoutACommit_IsAnOverlap', () => {
  const dir = initWith(indep(2));
  progressLog(dir, [['1', 'story-started'], ['2', 'story-started'], ['1', 'story-committed']]);
  const r = run(dir, 'sequence', '--feature', '123');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^overlap: story-started #2 while #1 in flight$/m);
});

test('Sequence_StartedCommittedStartedCommitted_Ok', () => {
  const dir = initWith(indep(2));
  progressLog(dir, [['1', 'story-started'], ['1', 'story-committed'], ['2', 'story-started'], ['2', 'story-committed']]);
  const r = run(dir, 'sequence', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok$/m);
  assert.doesNotMatch(r.out, /overlap/);
});

test('Stuck_WithNothingDependingOnIt_PrintsNoHeldLine', () => {
  const dir = initWith(indep(2));
  const r = run(dir, 'stuck', '--feature', '123', '--story', '1', '--reason', 'x');
  assert.match(r.out, /^needs-person: 1$/m);
  assert.doesNotMatch(r.out, /^held:/m, 'no dependents, no held line');
});

test('Sequence_StoryStuckReleasesTheStoryInFlight', () => {
  const dir = initWith(indep(2));
  progressLog(dir, [['1', 'story-started'], ['1', 'story-stuck'], ['2', 'story-started'], ['2', 'story-committed']]);
  const r = run(dir, 'sequence', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok$/m, 'a stuck story is no longer in flight');
});

test('Sequence_RestartOfTheSameStory_IsNotAnOverlap', () => {
  const dir = initWith(indep(2));
  progressLog(dir, [['1', 'story-started'], ['1', 'story-started'], ['1', 'story-committed']]);
  const r = run(dir, 'sequence', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok$/m);
});

// ── review panel: values read from the state file reach git as arguments, so they are checked ──

test('Set_BaseThatLooksLikeAnOption_IsRefusedAndNotWritten', () => {
  const dir = home(AB);
  init(dir);
  const r = run(dir, 'set', '--feature', '123', 'base=--output=x');
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /bad branch name for base: --output=x/);
  assert.equal(readState(dir, '123').header.base, 'main', 'the refused value was not written');
  assert.equal(run(dir, 'set', '--feature', '123', 'base=release/2026.11').code, 0, 'a real branch name is still accepted');
});

test('Resume_StateFileBaseThatLooksLikeAnOption_IsRefusedAndGitNeverSeesIt', () => {
  const { wt } = featureRepo(['Add the orders table\n\nStory: #201']);
  const dir = home(AB);
  init(dir);
  const planted = path.join(os.tmpdir(), `fstate-planted-${process.pid}.txt`);
  fs.rmSync(planted, { force: true });
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^base: .*$/m, `base: --output=${planted.split(path.sep).join('/')}`));
  const r = resume(dir, wt);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /bad branch name for base/);
  assert.equal(fs.existsSync(planted), false, 'git was never run with the planted option, so no file was created');
});

test('Resume_StoryIdWithARegexDot_DoesNotMatchAnotherStorysCommit', () => {
  // Story 1.2 must not claim the commit "Story: #1x2": the id is matched as text, never as a pattern.
  const { wt } = featureRepo(['Other work\n\nStory: #1x2']);
  const dir = home([{ id: '1.2', title: 'Dotted', state: 'OPEN', blockers: [] }]);
  init(dir);
  const r = resume(dir, wt);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /^skip 1\.2/m, 'a look-alike commit with x for the dot is not 1.2');
  assert.match(r.out, /^story 1\.2$/m, 'it is still to build');
  const own = featureRepo(['Real\n\nStory: #1.2']);
  const dir2 = home([{ id: '1.2', title: 'Dotted', state: 'OPEN', blockers: [] }]);
  init(dir2);
  assert.match(resume(dir2, own.wt).out, /^skip 1\.2: committed/m, 'its own commit is still found');
});

test('ReadState_DropsAStoryRowWithABadId', () => {
  const dir = home(AB);
  init(dir);
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.appendFileSync(file, 'story ../evil: status=pending\nstory --all: status=pending\n');
  assert.deepEqual(readState(dir, '123').stories.map((s) => s.id), ['201', '202'], 'only well-formed ids survive; the two real stories prove the file was read');
});

// ── several sessions at once (F73 #82): claim and together ───────────────

const NOW = '2026-11-04T10:00:00Z';

function featureDir(dir, fid) {
  const f = path.join(dir, 'tasks', 'features', fid);
  fs.mkdirSync(f, { recursive: true });
  return f;
}

// One progress.log line in progress.js's own format, at the given time.
function logLine(fid, ts, event = 'step', sid = '1') {
  return `[harness] ts=${ts} feature=${fid} story=${sid} event=${event} phase=coding detail="x"\n`;
}

function claimed(dir, session, fid = '123') {
  fs.writeFileSync(path.join(featureDir(dir, fid), 'claim.md'), `session: ${session}\nclaimed: 2026-11-04T08:00:00Z\n`);
}

const claimFile = (dir, fid = '123') => path.join(dir, 'tasks', 'features', fid, 'claim.md');

function claim(dir, session, ...extra) {
  return run(dir, 'claim', '--feature', '123', '--session', session, '--now', NOW, ...extra);
}

test('Claim_OtherSessionActiveWithin30m_Busy', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:55:00Z', 'story-started'));
  const before = fs.readFileSync(claimFile(dir), 'utf8');
  const r = claim(dir, 's2');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^busy 123: session s1, last activity 5m ago \(story-started\)/m);
  assert.doesNotMatch(r.out, /^free$/m);
  assert.equal(fs.readFileSync(claimFile(dir), 'utf8'), before, 'the claim is unchanged');
  // Companion: 29 minutes is still active.
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:31:00Z'));
  assert.equal(claim(dir, 's2').code, 1, '29 minutes old is still busy');
});

// `live`: is another session working on this Feature right now? Reuses the claim's own activity
// reading (progress.log, phase.md, the running story's phase.md, the test-lock heartbeat).
function live(dir, fid = '123') {
  return run(dir, 'live', '--feature', fid, '--now', NOW);
}

test('Live_ActivityWithin30m_PrintsLiveAndExit0', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:55:00Z', 'story-started'));
  const r = live(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^live 123: idle 5m$/m);
  // Companion: 29 minutes is still live; the claim's own 08:00 time is not what is read.
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:31:00Z'));
  assert.equal(live(dir).code, 0, '29 minutes is still live');
});

test('Live_NothingFor30m_PrintsIdleAndExit1', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:30:00Z'));
  const r = live(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^idle 123: 30m$/m);
  assert.doesNotMatch(r.out, /^live/m);
  // A Feature with no record at all is not live either.
  const empty = live(home([]), '999');
  assert.equal(empty.code, 1, empty.out);
  assert.match(empty.out, /^idle 999:/m);
});

test('Live_HeartbeatCountsAsActivity', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T08:00:00Z'));
  const hb = path.join(featureDir(dir, '123'), 'heartbeat');
  fs.writeFileSync(hb, '');
  const stamp = new Date('2026-11-04T09:50:00Z');
  fs.utimesSync(hb, stamp, stamp);
  const r = live(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^live 123: idle 10m$/m);
  // Companion: the same heartbeat, 40 minutes old, is idle.
  const old = new Date('2026-11-04T09:20:00Z');
  fs.utimesSync(hb, old, old);
  assert.equal(live(dir).code, 1);
});

// The claim's own time is activity: a Feature whose only record is a claim made 10 minutes ago is live.
test('Live_OnlyTheClaimItself10mOld_IsLive', () => {
  const dir = home([]);
  featureDir(dir, '123');
  fs.writeFileSync(claimFile(dir), 'session: s1\nclaimed: 2026-11-04T09:50:00Z\n');
  const r = live(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^live 123: idle 10m$/m);
  // Companion: the same lone claim, 40 minutes old, is idle (so it is the claim's time that decides).
  fs.writeFileSync(claimFile(dir), 'session: s1\nclaimed: 2026-11-04T09:20:00Z\n');
  const old = live(dir);
  assert.equal(old.code, 1, old.out);
  assert.match(old.out, /^idle 123: 40m$/m);
});

test('Claim_OtherSessionIdle30m_FreeAndTakesIt', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:30:00Z'));
  const r = claim(dir, 's2');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^free$/m);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^session: s2$/m, 'the claim now names this session');
  // Companion: a newer phase.md keeps the Feature active even when the log is old.
  const dir2 = home([]);
  claimed(dir2, 's1');
  fs.writeFileSync(path.join(featureDir(dir2, '123'), 'progress.log'), logLine('123', '2026-11-04T08:00:00Z'));
  fs.writeFileSync(path.join(featureDir(dir2, '123'), 'phase.md'), 'schemaVersion: 1\nphase: coding\nrole: builder\nupdated: 2026-11-04T09:50:00Z\nskill: implement\ndetail: x\n');
  assert.equal(claim(dir2, 's2').code, 1, 'a fresh phase.md means busy');
});

test('Claim_SameSession_Free', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:58:00Z'));
  const r = claim(dir, 's1');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^free$/m);
  assert.equal(claim(dir, 's2').code, 1, 'companion: another session is still refused on the same fixture');
});

test('Claim_NoClaimYet_FreeAndWritten', () => {
  const dir = home([]);
  assert.ok(!fs.existsSync(path.join(dir, 'tasks', 'features', '123', 'feature-state.md')), 'no feature-state.md yet');
  const r = claim(dir, 's1');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^free$/m);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^session: s1$/m);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^claimed: \d{4}-\d\d-\d\dT/m);
});

test('Claim_TakeOver_WritesRegardless', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:59:00Z'));
  assert.equal(claim(dir, 's2').code, 1, 'companion: without --take-over it is busy');
  const r = claim(dir, 's2', '--take-over');
  assert.equal(r.code, 0, r.out);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^session: s2$/m);
});

test('Claim_UnsubstitutedSessionId_Refused', () => {
  const dir = home([]);
  const r = claim(dir, '${CLAUDE_SESSION_ID}');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /no session id: /);
  assert.ok(!fs.existsSync(claimFile(dir)), 'nothing was written');
  assert.equal(claim(dir, '').code, 2, 'an empty id is refused too');
  // Even when the claim on disk holds the same literal, it is never treated as a match.
  claimed(dir, '${CLAUDE_SESSION_ID}');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:59:00Z'));
  assert.equal(claim(dir, '${CLAUDE_SESSION_ID}').code, 2);
  assert.equal(claim(dir, 's9').code, 1, 'companion: a real id is refused as busy, so the literal was not the holder');
});

function twoLogs(dir, a, b) {
  const write = (fid, rows) => fs.writeFileSync(path.join(featureDir(dir, fid), 'progress.log'),
    rows.map(([ts, event, sid]) => logLine(fid, ts, event, sid)).join(''));
  write('123', a);
  write('124', b);
}

test('Together_StoriesOfTwoFeaturesInterleave_Ok', () => {
  const dir = home([]);
  twoLogs(dir,
    [['2026-11-04T10:00:00Z', 'story-started', '1'], ['2026-11-04T10:20:00Z', 'story-committed', '1']],
    [['2026-11-04T10:10:00Z', 'story-started', '5'], ['2026-11-04T10:30:00Z', 'story-committed', '5']]);
  const r = run(dir, 'together', '--feature', '123', '--with', '124');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok$/m);
  assert.doesNotMatch(r.out, /apart/);
  // The other orientation: the first Feature's start falls inside the second one's window.
  twoLogs(dir,
    [['2026-11-04T10:15:00Z', 'story-started', '1'], ['2026-11-04T10:40:00Z', 'story-committed', '1']],
    [['2026-11-04T10:00:00Z', 'story-started', '5'], ['2026-11-04T10:30:00Z', 'story-committed', '5']]);
  assert.match(run(dir, 'together', '--feature', '123', '--with', '124').out, /^ok$/m);
});

test('Together_OneAfterTheOther_Apart', () => {
  const dir = home([]);
  twoLogs(dir,
    [['2026-11-04T10:00:00Z', 'story-started', '1'], ['2026-11-04T10:20:00Z', 'story-committed', '1']],
    [['2026-11-04T10:30:00Z', 'story-started', '5'], ['2026-11-04T10:50:00Z', 'story-committed', '5']]);
  const r = run(dir, 'together', '--feature', '123', '--with', '124');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^apart: /m);
  assert.doesNotMatch(r.out, /^ok$/m);
  // Companion: the same logs moved to overlap are ok, so the command did read both files.
  twoLogs(dir,
    [['2026-11-04T10:00:00Z', 'story-started', '1'], ['2026-11-04T10:40:00Z', 'story-committed', '1']],
    [['2026-11-04T10:30:00Z', 'story-started', '5'], ['2026-11-04T10:50:00Z', 'story-committed', '5']]);
  assert.match(run(dir, 'together', '--feature', '123', '--with', '124').out, /^ok$/m);
});

// ── review fixes for #82 ─────────────────────────────────────────────────

const { cmdClaim } = require(SCRIPT);

function inProcess(fn) {
  const lines = [];
  const real = process.stdout.write;
  process.stdout.write = (s) => { lines.push(String(s)); return true; };
  try { return { code: fn(), out: lines.join('') }; } finally { process.stdout.write = real; }
}

test('Claim_ClaimAppearsBetweenReadAndWrite_SecondSessionGetsBusy', () => {
  assert.equal(typeof cmdClaim, 'function', 'cmdClaim is exported');
  const dir = home([]);
  featureDir(dir, '123');
  // s2 read "no claim"; before it writes, s1 claims the Feature.
  const hooks = { afterRead: () => fs.writeFileSync(claimFile(dir), 'session: s1\nclaimed: 2026-11-04T09:59:00Z\n') };
  const r = inProcess(() => cmdClaim(dir, { feature: '123', session: 's2', now: NOW }, hooks));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^busy 123: session s1/m);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^session: s1$/m, 's1 still holds the claim');
  // Companion: with nothing in between, the same call takes the claim.
  const dir2 = home([]);
  const r2 = inProcess(() => cmdClaim(dir2, { feature: '123', session: 's2', now: NOW }, {}));
  assert.equal(r2.code, 0, r2.out);
  assert.match(fs.readFileSync(claimFile(dir2), 'utf8'), /^session: s2$/m);
});

test('Claim_TwoSessionsTakeOverTheSameStaleClaim_OnlyOneGetsFree', () => {
  const dir = home([]);
  claimed(dir, 's1'); // stale: claimed two hours ago, nothing since
  // s2 judged s1's claim stale; before s2 acts, s3 took it over.
  const hooks = { afterRead: () => fs.writeFileSync(claimFile(dir), 'session: s3\nclaimed: 2026-11-04T09:59:00Z\n') };
  const r = inProcess(() => cmdClaim(dir, { feature: '123', session: 's2', now: NOW }, hooks));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^busy 123: session s3/m);
  assert.doesNotMatch(r.out, /^free$/m);
  assert.match(fs.readFileSync(claimFile(dir), 'utf8'), /^session: s3$/m, 's3 still holds the claim');
  assert.deepEqual(fs.readdirSync(path.dirname(claimFile(dir))), ['claim.md'], 'no file left aside');
  // Companion: with nobody in between the take-over succeeds and leaves nothing aside.
  const dir2 = home([]);
  claimed(dir2, 's1');
  const r2 = inProcess(() => cmdClaim(dir2, { feature: '123', session: 's2', now: NOW }, {}));
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /^took over 123 from session s1/m);
  assert.match(fs.readFileSync(claimFile(dir2), 'utf8'), /^session: s2$/m);
  assert.deepEqual(fs.readdirSync(path.dirname(claimFile(dir2))), ['claim.md']);
  // The claim vanishes between read and take-over (another session moved it away): busy or re-claimed, never both free.
  const dir3 = home([]);
  claimed(dir3, 's1');
  const gone = { afterRead: () => { fs.rmSync(claimFile(dir3)); fs.writeFileSync(claimFile(dir3), 'session: s4\nclaimed: 2026-11-04T09:59:00Z\n'); } };
  assert.equal(inProcess(() => cmdClaim(dir3, { feature: '123', session: 's2', now: NOW, 'take-over': 'true' }, gone)).code, 1, 'an explicit take-over also loses to a claim made since it read');
});

test('Claim_ReplaceFails_LeavesNoTempFile_AndRetriesOnEperm', () => {
  const dir = home([]);
  claimed(dir, 's1');
  const folder = path.dirname(claimFile(dir));
  const realRename = fs.renameSync;
  // The session's own claim is replaced in place; the rename always fails.
  fs.renameSync = () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };
  try {
    assert.throws(() => inProcess(() => cmdClaim(dir, { feature: '123', session: 's1', now: NOW })), /cannot replace the claim/);
  } finally {
    fs.renameSync = realRename;
  }
  assert.deepEqual(fs.readdirSync(folder), ['claim.md'], 'no .tmp file left behind');
  // Companion: an EPERM that goes away on the third try is retried and succeeds.
  let calls = 0;
  fs.renameSync = (a, b) => { calls++; if (calls < 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return realRename(a, b); };
  try {
    assert.equal(inProcess(() => cmdClaim(dir, { feature: '123', session: 's1', now: NOW })).code, 0);
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(calls, 3, 'renamed on the third try');
  assert.deepEqual(fs.readdirSync(folder), ['claim.md']);
});

test('Claim_StaleTakeOver_IsAnnounced', () => {
  const dir = home([]);
  claimed(dir, 's1');
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'progress.log'), logLine('123', '2026-11-04T09:20:00Z'));
  const r = claim(dir, 's2');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^took over 123 from session s1, idle 40m$/m);
  assert.match(r.out, /^free$/m);
  // Companions: the same session, a claim nobody held and an explicit --take-over say nothing of the kind.
  assert.doesNotMatch(claim(dir, 's2').out, /took over/, 'its own claim again');
  assert.doesNotMatch(claim(home([]), 's1').out, /took over/, 'no earlier holder');
  const dir3 = home([]);
  claimed(dir3, 's1');
  fs.writeFileSync(path.join(featureDir(dir3, '123'), 'progress.log'), logLine('123', '2026-11-04T09:59:00Z'));
  assert.doesNotMatch(claim(dir3, 's2', '--take-over').out, /took over/, 'the person chose it');
});

test('Claim_TestLockHeartbeat_KeepsTheFeatureActive', () => {
  const dir = home([]);
  claimed(dir, 's1');
  const beat = path.join(featureDir(dir, '123'), 'heartbeat');
  fs.writeFileSync(beat, '2026-11-04T09:50:00Z\n');
  const at = new Date('2026-11-04T09:50:00Z');
  fs.utimesSync(beat, at, at);
  const r = claim(dir, 's2');
  assert.equal(r.code, 1, r.out);
  // The same heartbeat is written while a session waits for CI, so the message names both.
  assert.match(r.out, /^busy 123: session s1, last activity 10m ago \(test lock or CI wait\)/m);
  // Companion: an old heartbeat does not hold the claim.
  const old = new Date('2026-11-04T09:00:00Z');
  fs.utimesSync(beat, old, old);
  assert.equal(claim(dir, 's2').code, 0, 'a 60-minute-old heartbeat is idle');
});

test('Claim_RunningStorysPhaseMd_KeepsTheFeatureActive', () => {
  const dir = home(AB);
  init(dir);
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', 'status=running').code, 0);
  claimed(dir, 's1');
  const storyDir = path.join(dir, 'tasks', 'stories', '201');
  fs.mkdirSync(storyDir, { recursive: true });
  fs.writeFileSync(path.join(storyDir, 'phase.md'), 'schemaVersion: 1\nphase: coding\nrole: builder\nupdated: 2026-11-04T09:50:00Z\nskill: implement\ndetail: Step 2 build\n');
  const r = claim(dir, 's2');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^busy 123: session s1, last activity 10m ago \(Step 2 build\)/m);
  // Companion: once the story is no longer running its phase.md is not read.
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', 'status=committed').code, 0);
  assert.equal(claim(dir, 's2').code, 0, 'a finished story\'s phase.md does not hold the claim');
});

test('Claim_ClaimedTimeIsTheLastResort', () => {
  const dir = home([]);
  fs.writeFileSync(path.join(featureDir(dir, '123'), 'claim.md'), 'session: s1\nclaimed: 2026-11-04T09:45:00Z\n');
  const r = claim(dir, 's2');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^busy 123: session s1, last activity 15m ago \(claimed\)/m);
  claimed(dir, 's1');
  assert.equal(claim(dir, 's2').code, 0, 'companion: claimed two hours ago and nothing since is free');
});

test('Together_StoryStillInFlight_CountsAsRunning', () => {
  const dir = home([]);
  twoLogs(dir,
    [['2026-11-04T10:00:00Z', 'story-started', '1']],
    [['2026-11-04T10:10:00Z', 'story-started', '5'], ['2026-11-04T10:30:00Z', 'story-committed', '5']]);
  const r = run(dir, 'together', '--feature', '123', '--with', '124');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok$/m);
  // Companion: an in-flight story that started after the other Feature's last story ended is apart.
  twoLogs(dir,
    [['2026-11-04T11:00:00Z', 'story-started', '1']],
    [['2026-11-04T10:10:00Z', 'story-started', '5'], ['2026-11-04T10:30:00Z', 'story-committed', '5']]);
  assert.match(run(dir, 'together', '--feature', '123', '--with', '124').out, /^apart: /m);
  // The latest commit counts, not the last line.
  twoLogs(dir,
    [['2026-11-04T10:00:00Z', 'story-started', '1'], ['2026-11-04T10:20:00Z', 'story-committed', '1']],
    [['2026-11-04T10:10:00Z', 'story-started', '5'], ['2026-11-04T10:50:00Z', 'story-committed', '5'], ['2026-11-04T10:05:00Z', 'step', '5']]);
  assert.match(run(dir, 'together', '--feature', '123', '--with', '124').out, /^ok$/m);
});

// ── approve (story #6j2VQr5PCV64PGx2): the approval step done by a script ───────────────────────────

const QDIR = path.join(__dirname, '..', 'bin', 'questions.js');
const Q1_TEXT = 'Name the orders table how?';
const Q2_TEXT = 'Which name for the new page?';
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function option(id, label, recommended) {
  const o = { id, label, means: `means ${id}`, pros: [`pro of ${id}`], cons: [`con of ${id}`], pickIf: `pick ${id} if`, skipIf: `skip ${id} if` };
  return recommended ? { ...o, recommended: true } : o;
}

// Two options per question; the first is the recommended one unless told otherwise.
function question(id, text, [first, second], answer, recommendedId = first) {
  const options = [option(first, `Label ${first}`, first === recommendedId), option(second, `Label ${second}`, second === recommendedId)];
  return { id, text, options, answer };
}
const Q1 = (answer) => question('q1', Q1_TEXT, ['orders', 'order_rows'], answer);
const Q2 = (answer) => question('q2', Q2_TEXT, ['nearest', 'other'], answer);
// q2 with no recommended option, answered: only the validation can refuse it.
const Q2_NO_RECOMMENDED = () => ({
  ...Q2('nearest'),
  options: [option('nearest', 'Label nearest', false), option('other', 'Label other', false)],
});

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// Every file under dir, as { relative path: content }: a byte comparison of the whole root.
function snapshot(dir) {
  const out = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8');
    }
  }(dir));
  return out;
}

// A stub tracker adapter in its own folder (outside the root): set-status.sh records "$1 $2" in a file.
function stubAdapter(exitCode = 0) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-adapter-'));
  const record = path.join(folder, 'record.txt');
  const body = exitCode === 0
    ? `#!/bin/sh\necho "$1 $2" >> "${record}"\n`
    : `#!/bin/sh\necho "$1 $2" >> "${record}"\necho "tracker unreachable: stub" >&2\necho "second error line" >&2\nexit ${exitCode}\n`;
  fs.writeFileSync(path.join(folder, 'set-status.sh'), body, { mode: 0o755 });
  return { folder, record };
}

const PLAN_TEXT = '# Plan\n\n## Story #201 — Add the orders table\n\nbody one\n\n## Story #202 — Show orders on the page\n\nbody two\n';

// A Feature 123 at its plan gate: gate shown, not approved, a plan and a questions file.
function gateFeature({ q1 = 'orders', q2 = null, gateShown = true, questions } = {}) {
  const dir = home(AB);
  assert.equal(init(dir).code, 0);
  if (gateShown) assert.equal(run(dir, 'set', '--feature', '123', 'gate-shown=yes').code, 0);
  const folder = path.join(dir, 'tasks', 'features', '123');
  fs.writeFileSync(path.join(folder, 'plan.md'), PLAN_TEXT);
  if (questions !== false) writeJson(path.join(folder, 'questions.json'), questions || [Q1(q1), Q2(q2)]);
  return dir;
}

const readText = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const featureFolder = (dir) => path.join(dir, 'tasks', 'features', '123');
const lines = (text) => text.split('\n');
const approve = (dir, ...extra) => run(dir, 'approve', '--feature', '123', ...extra);

function answerQuestion(dir, qid, optionId) {
  const r = spawnSync(process.execPath, [QDIR, 'answer', '--question', qid, '--option', optionId, '--feature', '123', '--root', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test('Approve_OneUnanswered_Exit1NamesQuestionNothingChanges', () => {
  // AC4
  const dir = gateFeature({ q1: 'orders', q2: null });
  fs.writeFileSync(path.join(featureFolder(dir), 'progress.log'), '[harness] ts=2026-12-14T09:00:00Z feature=123 event=phase phase=planning detail="x"\n');
  const stub = stubAdapter();
  const before = snapshot(dir);
  assert.ok(before[path.join('tasks', 'features', '123', 'questions.json')], 'companion: the fixture holds the questions file');
  assert.equal(path.join('tasks', 'features', '123', 'decisions-log.md') in before, false, 'companion: no decisions-log to start with');
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 1, r.out);
  assert.ok(lines(r.out).includes(`unanswered: q2 "${Q2_TEXT}"`), r.out);
  assert.equal(lines(r.out).some((l) => l.startsWith('unanswered: q1')), false, 'the answered q1 is not listed');
  assert.deepEqual(snapshot(dir), before, 'every byte of the root is as it was: feature-state.md, plan.md, progress.log, questions.json, no decisions-log.md');
  assert.equal(fs.existsSync(stub.record), false, 'the tracker was never called');
});

// Story #6j2VR4rpGGvvPPgR: opening a PR with a suite that did not run is only ever the person's own answer.
test('Approve_TakeRecommended_NeverAnswersDidNotRun (AC3)', () => {
  const didNotRun = { ...question('pause-1', 'The e2e suite cannot run. What now?', ['open-pr', 'install'], null), kind: 'did-not-run', suite: 'e2e' };
  const dir = gateFeature({ questions: [Q2(null), didNotRun] });
  const stub = stubAdapter();
  const before = snapshot(dir);
  const refused = approve(dir, '--take-recommended', '--tracker-dir', stub.folder);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /\bpause-1\b/, 'the refusal names the question');
  assert.doesNotMatch(refused.out, /\bq2\b/, 'the other question is still taken as recommended');
  assert.deepEqual(snapshot(dir), before, 'nothing is written');

  answerQuestion(dir, 'pause-1', 'install');
  const ok = approve(dir, '--take-recommended', '--tracker-dir', stub.folder);
  assert.equal(ok.code, 0, ok.out);
  const saved = JSON.parse(readText(featureFolder(dir), 'questions.json'));
  assert.deepEqual(saved.map((q) => q.answer), ['nearest', 'install']);
});

test('Approve_AllAnswered_ApprovedTrackerMovedRunStarted', () => {
  // AC1
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const stub = stubAdapter();
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  assert.ok(lines(r.out).includes('approved 123'), r.out);
  const s = readState(dir, '123');
  assert.equal(s.header['plan-approved'], 'yes');
  assert.equal(s.header.phase, 'coding');
  assert.equal(fs.existsSync(stub.record), true, 'the stub adapter was invoked');
  assert.equal(readText(stub.record), '123 in-progress\n');
  const log = lines(readText(featureFolder(dir), 'progress.log')).filter(Boolean);
  assert.ok(log.length >= 1, 'progress.log has lines');
  assert.match(log[log.length - 1], /feature=123 .*event=run-started phase=planning/);
  assert.match(log[log.length - 1], /2 stories/);
});

test('Approve_RelativeRootAndTrackerDir_StillRunsTheAdapter', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const stub = stubAdapter();
  const parent = path.dirname(dir);
  const r = spawnSync(process.execPath, [SCRIPT, 'approve', '--feature', '123',
    '--root', path.relative(parent, dir), '--tracker-dir', path.relative(parent, stub.folder)], { cwd: parent, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(stub.record), true, 'the adapter ran although root and tracker-dir were relative');
  assert.equal(readText(stub.record), '123 in-progress\n');
});

test('Approve_WritesEachAnswerToPlanAndDecisionsLog', () => {
  // AC2
  const dir = gateFeature({ q1: { custom: 'orders_v2' }, q2: 'other' });
  const stub = stubAdapter();
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  const plan = readText(featureFolder(dir), 'plan.md');
  assert.ok(plan.startsWith(PLAN_TEXT), 'the plan text is kept and the Answers come after the last story section');
  const tail = plan.slice(PLAN_TEXT.length);
  assert.equal((plan.match(/^## Answers$/gm) || []).length, 1, 'one Answers section');
  assert.ok(tail.includes('## Answers'), 'the section comes after the last story');
  assert.ok(lines(tail).includes(`- q1 ${Q1_TEXT} → orders_v2`), tail);
  assert.ok(lines(tail).includes(`- q2 ${Q2_TEXT} → Label other`), tail);
  const decisions = lines(readText(featureFolder(dir), 'decisions-log.md'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q1_TEXT} → orders_v2 (the person's answer at the plan gate)`), decisions.join('\n'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q2_TEXT} → Label other (the person's answer at the plan gate)`), decisions.join('\n'));
  assert.equal(decisions.filter((l) => l.startsWith('- ')).length, 2, 'one line per answer, no more');
  assert.equal(fs.existsSync(path.join(featureFolder(dir), 'questions.json')), true, 'questions.json is never deleted');
});

test('Approve_DemoPath_RefusesThenApproves', () => {
  // AC1 Demo: refuse with q2 unanswered, answer it, approve.
  const dir = gateFeature({ q1: 'orders', q2: null });
  const stub = stubAdapter();
  const refused = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(refused.code, 1, refused.out);
  assert.ok(lines(refused.out).includes(`unanswered: q2 "${Q2_TEXT}"`), refused.out);
  assert.equal(readState(dir, '123').header['plan-approved'], 'no');
  assert.equal(fs.existsSync(stub.record), false);
  answerQuestion(dir, 'q2', 'nearest');
  const ok = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(ok.code, 0, ok.out);
  const s = readState(dir, '123');
  assert.equal(s.header['plan-approved'], 'yes');
  assert.equal(s.header.phase, 'coding');
  assert.equal(readText(stub.record), '123 in-progress\n');
  const log = lines(readText(featureFolder(dir), 'progress.log')).filter((l) => l.includes('event=run-started'));
  assert.equal(log.length, 1);
  assert.match(log[0], /feature=123 .*event=run-started phase=planning/);
  assert.ok(lines(readText(featureFolder(dir), 'plan.md')).includes(`- q2 ${Q2_TEXT} → Label nearest`));
});

test('Resume_GateShownUnanswered_ListsQuestionsNoApproveLine', () => {
  // AC3
  const dir = gateFeature({ q1: 'orders', q2: null });
  const before = snapshot(dir);
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  const out = lines(r.out);
  assert.ok(out[0].startsWith('answer-first: 1 unanswered'), out[0]);
  assert.equal(out[1], `unanswered: q2 "${Q2_TEXT}"`);
  assert.equal(out.some((l) => l.startsWith('approve:')), false, 'no approve: line while a question is unanswered');
  assert.equal(out.some((l) => l.startsWith('show-gate:')), false);
  assert.deepEqual(snapshot(dir), before, 'the resume changed no file');
});

test('Resume_GateShownAllAnswered_ApproveLineThenApprove', () => {
  // AC3
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  const first = lines(r.out)[0];
  assert.match(first, /^approve: the plan was not approved yet; this resume is the approval/);
  assert.ok(first.includes('feature-state.js approve --feature 123'), first);
  assert.equal(lines(r.out).some((l) => l.startsWith('answer-first:')), false);
  const stub = stubAdapter();
  const a = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(a.code, 0, a.out);
  const s = readState(dir, '123');
  assert.equal(s.header['plan-approved'], 'yes');
  assert.equal(s.header.phase, 'coding');
});

test('Resume_GateShownNoQuestionsFile_ApproveLine', () => {
  // AC3: with no questions file the resume keeps today's approve: line.
  const dir = gateFeature({ questions: false });
  const r = run(dir, 'resume', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.match(lines(r.out)[0], /^approve: the plan was not approved yet; this resume is the approval/);
  assert.equal(lines(r.out).some((l) => l.startsWith('answer-first:')), false);
});

test('Approve_TakeRecommended_FillsOnlyNulls', () => {
  // AC3
  const dir = gateFeature({ q1: { custom: 'orders_v2' }, q2: null });
  const stub = stubAdapter();
  const r = approve(dir, '--take-recommended', '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  const saved = JSON.parse(readText(featureFolder(dir), 'questions.json'));
  assert.deepEqual(saved.find((q) => q.id === 'q1').answer, { custom: 'orders_v2' }, 'the person\'s custom answer is kept');
  assert.equal(saved.find((q) => q.id === 'q2').answer, 'nearest', 'the null answer became the recommended option id');
  const decisions = lines(readText(featureFolder(dir), 'decisions-log.md'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q2_TEXT} → Label nearest (recommended answer taken at the plan gate)`), decisions.join('\n'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q1_TEXT} → orders_v2 (the person's answer at the plan gate)`), decisions.join('\n'));
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes');
});

test('Approve_GateNotShownOrInvalidFile_Refused', () => {
  // AC5: each refusal has its own fixture, so one fault cannot explain the other.
  const stub = stubAdapter();
  const notShown = gateFeature({ q1: 'orders', q2: 'nearest', gateShown: false });
  const beforeA = snapshot(notShown);
  const a = approve(notShown, '--tracker-dir', stub.folder);
  assert.equal(a.code, 1, a.out);
  assert.match(a.out, /gate not shown/);
  assert.doesNotMatch(a.out, /unanswered:/, 'every question was answered: the refusal is the gate check');
  assert.deepEqual(snapshot(notShown), beforeA);

  // q2 has no recommended option; every question is answered and the gate was shown.
  const invalid = gateFeature({ questions: [Q1('orders'), Q2_NO_RECOMMENDED()] });
  const beforeB = snapshot(invalid);
  const b = approve(invalid, '--tracker-dir', stub.folder);
  assert.equal(b.code, 1, b.out);
  assert.match(b.out, /q2: no recommended option/);
  assert.doesNotMatch(b.out, /unanswered:|gate not shown/, 'the refusal comes from validation alone');
  assert.deepEqual(snapshot(invalid), beforeB);
  assert.equal(fs.existsSync(stub.record), false, 'the tracker was never called');
});

test('Approve_TrackerFails_LoggedStillApproved', () => {
  // AC6
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const stub = stubAdapter(3);
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  assert.equal(readText(stub.record), '123 in-progress\n', 'the failing stub really ran');
  const log = lines(readText(featureFolder(dir), 'progress.log'));
  const err = log.filter((l) => l.includes('event=tracker-error'));
  assert.equal(err.length, 1, log.join('\n'));
  assert.ok(err[0].includes('tracker unreachable: stub'), 'the detail is the script\'s first error line');
  assert.equal(err[0].includes('second error line'), false);
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes');
  assert.equal(log.filter((l) => l.includes('event=run-started')).length, 1, 'the approval carried on to run-started');
});

test('Approve_NoAdapter_Skipped', () => {
  // AC6: the root has no .claude/trackers/active folder.
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false, 'companion: no adapter in this root');
  const r = approve(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(lines(r.out).includes('tracker: no adapter, move skipped'), r.out);
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes');
  assert.equal(lines(readText(featureFolder(dir), 'progress.log')).filter((l) => l.includes('event=tracker-error')).length, 0);
});

test('Approve_Twice_SecondIsNoOp', () => {
  // AC7
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const stub = stubAdapter();
  assert.equal(approve(dir, '--tracker-dir', stub.folder).code, 0);
  const after1 = snapshot(dir);
  const record1 = readText(stub.record);
  const runStarted = (d) => lines(readText(featureFolder(d), 'progress.log')).filter((l) => l.includes('event=run-started')).length;
  assert.equal(runStarted(dir), 1, 'companion: the first approve wrote the run-started line');
  const second = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(second.code, 0, second.out);
  assert.ok(lines(second.out).includes('already approved 123'), second.out);
  assert.deepEqual(snapshot(dir), after1, 'the second approve wrote nothing');
  assert.equal(readText(stub.record), record1, 'and moved no card');
  assert.equal(runStarted(dir), 1, 'one run-started line');
});

test('Approve_NoQuestionsFile_Approves', () => {
  // AC7
  const dir = gateFeature({ questions: false });
  const stub = stubAdapter();
  assert.equal(fs.existsSync(path.join(featureFolder(dir), 'questions.json')), false, 'companion: no questions file');
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  const s = readState(dir, '123');
  assert.equal(s.header['plan-approved'], 'yes');
  assert.equal(s.header.phase, 'coding');
  assert.equal(readText(stub.record), '123 in-progress\n');
});

test('Approve_NoQuestionsFile_WritesNoAnswersHeading', () => {
  const dir = gateFeature({ questions: false });
  assert.equal(approve(dir, '--tracker-dir', stubAdapter().folder).code, 0);
  assert.doesNotMatch(readText(featureFolder(dir), 'plan.md'), /^## Answers$/m, 'no questions: no empty Answers section');
  assert.equal(fs.existsSync(path.join(featureFolder(dir), 'decisions-log.md')), false);
});

test('Approve_RunStartedByPlanning_FirstApprovalStillMovesCardOnce (AC7)', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const planned = '[harness] ts=2026-12-14T09:00:00Z feature=123 event=run-started phase=planning detail="2 stories"\n';
  fs.writeFileSync(path.join(featureFolder(dir), 'progress.log'), planned);
  const stub = stubAdapter();
  const first = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(first.code, 0, first.out);
  assert.equal(fs.existsSync(stub.record), true, 'the first approval moves the card, whatever the log holds');
  assert.equal(readText(stub.record), '123 in-progress\n');
  const started = lines(readText(featureFolder(dir), 'progress.log')).filter((l) => l.includes('event=run-started'));
  assert.deepEqual(started, [planned.trimEnd()], 'the run-started line is still written only once');
  const second = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(second.code, 0, second.out);
  assert.equal(readText(stub.record), '123 in-progress\n', 'a second approval moves nothing');
});

// A progress.log nobody can append to: the run-started line cannot be written.
function lockedProgress(dir) {
  const file = path.join(featureFolder(dir), 'progress.log');
  fs.writeFileSync(file, '[harness] ts=2026-12-14T09:00:00Z feature=123 event=phase phase=planning detail="x"\n');
  fs.chmodSync(file, 0o444);
  return file;
}
const runStartedCount = (dir) => lines(readText(featureFolder(dir), 'progress.log')).filter((l) => l.includes('event=run-started')).length;

test('Approve_RunStartedWriteFails_Exit1NotApprovedThenRerunnable', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const stub = stubAdapter();
  const file = lockedProgress(dir);
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /run-started/, 'the message names the failed write');
  assert.equal(readState(dir, '123').header['plan-approved'], 'no', 'not approved, so approve can run again');
  assert.doesNotMatch(r.out, /^approved 123$/m);
  fs.chmodSync(file, 0o644);
  const again = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(again.code, 0, again.out);
  assert.ok(lines(again.out).includes('approved 123'), again.out);
  assert.equal(runStartedCount(dir), 1);
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes');
});

test('Approve_TrackerErrorDetailNamingRunStarted_StillMovesCardAndWritesRunStarted (A2)', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const forged = '[harness] ts=2026-12-14T09:00:00Z feature=123 event=tracker-error phase=planning detail="boom event=run-started phase=planning x"\n';
  fs.writeFileSync(path.join(featureFolder(dir), 'progress.log'), forged);
  const stub = stubAdapter();
  const r = approve(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  assert.equal(readText(stub.record), '123 in-progress\n', 'the card was moved');
  const real = lines(readText(featureFolder(dir), 'progress.log')).filter((l) => / event=run-started phase=planning detail="2 stories"/.test(l));
  assert.equal(real.length, 1, 'the real run-started line was written');
  assert.equal(runStartedCount(dir), 2, 'companion: the forged line is still there, plus the real one');
});

test('Approve_TrackerErrorWriteFails_PrintsWarn', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  lockedProgress(dir);
  const r = approve(dir, '--tracker-dir', stubAdapter(3).folder);
  assert.ok(lines(r.out).some((l) => l.startsWith('warn:') && l.includes('tracker-error')), r.out);
});

test('Approve_TakeRecommendedCrashBeforeQuestionsJson_RerunKeepsRecommendedMark', () => {
  const dir = gateFeature({ q1: 'orders', q2: null });
  const folder = featureFolder(dir);
  fs.writeFileSync(path.join(folder, 'decisions-log.md'), '');
  // Only the rename that puts questions.json in place fails; plan.md and the log are written.
  const preload = path.join(dir, 'crash.js');
  fs.writeFileSync(preload, `const fs = require('node:fs');
const rename = fs.renameSync;
fs.renameSync = (from, to) => { if (String(to).endsWith('questions.json')) throw new Error('crash before questions.json'); rename(from, to); };
`);
  const crashed = spawnSync(process.execPath, ['-r', preload, SCRIPT, 'approve', '--feature', '123', '--take-recommended', '--tracker-dir', stubAdapter().folder, '--root', dir], { encoding: 'utf8' });
  assert.equal(crashed.status, 1, crashed.stdout + crashed.stderr);
  assert.match(crashed.stdout + crashed.stderr, /crash before questions\.json/, 'companion: it stopped at questions.json');
  assert.match(readText(folder, 'plan.md'), /^## Answers$/m, 'the plan and the log are written before questions.json');
  assert.ok(lines(readText(folder, 'decisions-log.md')).includes(`- [plan-gate] ${Q2_TEXT} → Label nearest (recommended answer taken at the plan gate)`));
  assert.equal(JSON.parse(readText(folder, 'questions.json')).find((q) => q.id === 'q2').answer, null, 'the null is still there');
  assert.equal(approve(dir).code, 1, 'without --take-recommended the open question still refuses');
  const again = approve(dir, '--take-recommended', '--tracker-dir', stubAdapter().folder);
  assert.equal(again.code, 0, again.out);
  const log = lines(readText(folder, 'decisions-log.md')).filter((l) => l.startsWith('- '));
  assert.equal(log.length, 2, log.join('\n'));
  assert.ok(log.every((l) => !l.includes(`${Q2_TEXT} → Label nearest (the person's`)), 'q2 is never logged as the person\'s answer');
  assert.equal((readText(folder, 'plan.md').match(/^## Answers$/gm) || []).length, 1);
});

test('Approve_RerunAfterPartialApprove_OneAnswersOneLogLineEachOneRunStarted', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const folder = featureFolder(dir);
  fs.writeFileSync(path.join(folder, 'plan.md'), `${PLAN_TEXT}\n## Answers\n\n- q1 ${Q1_TEXT} → Label orders\n- q2 ${Q2_TEXT} → Label nearest\n`);
  fs.writeFileSync(path.join(folder, 'decisions-log.md'),
    `- [plan-gate] ${Q1_TEXT} → Label orders (the person's answer at the plan gate)\n- [plan-gate] ${Q2_TEXT} → Label nearest (the person's answer at the plan gate)\n`);
  const r = approve(dir, '--tracker-dir', stubAdapter().folder);
  assert.equal(r.code, 0, r.out);
  assert.equal((readText(folder, 'plan.md').match(/^## Answers$/gm) || []).length, 1);
  assert.equal(lines(readText(folder, 'decisions-log.md')).filter((l) => l.startsWith('- ')).length, 2);
  assert.equal(runStartedCount(dir), 1);
  assert.equal(readState(dir, '123').header['plan-approved'], 'yes');
});

test('Approve_RootNotCwd_AdapterRunsInRoot', () => {
  const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-adapter-'));
  const record = path.join(folder, 'cwd.txt');
  fs.writeFileSync(path.join(folder, 'set-status.sh'), `#!/bin/sh\npwd -P > "${record}"\n`, { mode: 0o755 });
  assert.notEqual(fs.realpathSync(process.cwd()), fs.realpathSync(dir), 'companion: the test process is not in the root');
  assert.equal(approve(dir, '--tracker-dir', folder).code, 0);
  assert.equal(readText(record).trim(), fs.realpathSync(dir));
});

test('Resume_QuestionsFileNotValid_AnswerFirstNotApprove', () => {
  for (const text of ['{ not json', '{"q1": 1}']) {
    const dir = gateFeature({ q1: 'orders', q2: 'nearest' });
    fs.writeFileSync(path.join(featureFolder(dir), 'questions.json'), text);
    const r = run(dir, 'resume', '--feature', '123');
    assert.equal(r.code, 0, r.out);
    assert.equal(lines(r.out)[0], 'answer-first: questions.json is not valid; fix it first', r.out);
    assert.ok(lines(r.out)[1].startsWith('questions.json:'), 'the problem follows');
    assert.doesNotMatch(r.out, /^approve:/m);
  }
});

// A single story 42 at its plan gate: the header of executor-state.md, a plan and a questions file.
const STORY_STATE = (gateLine = 'gate-shown: yes') => `# Executor state — story 42

run-mode: autonomous
skill: implement
flags: --step
branch: implement/42
step: plan
updated: 2026-12-14T10:00:00Z
${gateLine}
plan-approved: no

## Red evidence

- none yet
`;

function gateStory({ q1 = 'orders', q2 = null, state = STORY_STATE(), questions } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-story-'));
  const folder = path.join(dir, 'tasks', 'stories', '42');
  fs.mkdirSync(folder, { recursive: true });
  if (state !== null) fs.writeFileSync(path.join(folder, 'executor-state.md'), state);
  fs.writeFileSync(path.join(folder, 'plan.md'), '# Plan\n\n## Story #42 — Do the thing\n\nbody\n');
  writeJson(path.join(folder, 'questions.json'), questions || [Q1(q1), Q2(q2)]);
  return dir;
}
const storyFolder = (dir) => path.join(dir, 'tasks', 'stories', '42');
const approveStory = (dir, ...extra) => run(dir, 'approve', '--story', '42', ...extra);

test('ApproveStory_AllAnswered_WritesAnswersAndApproval', () => {
  // AC8
  const dir = gateStory({ q1: { custom: 'orders_v2' }, q2: 'nearest' });
  const stub = stubAdapter();
  const stateBefore = readText(storyFolder(dir), 'executor-state.md');
  const r = approveStory(dir, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  assert.ok(lines(r.out).includes('approved 42'), r.out);
  const expected = stateBefore.replace('plan-approved: no', 'plan-approved: yes');
  assert.notEqual(expected, stateBefore, 'companion: the fixture really said plan-approved: no');
  assert.equal(readText(storyFolder(dir), 'executor-state.md'), expected, 'only the plan-approved line changed: step, run-mode, updated and every section kept');
  const plan = readText(storyFolder(dir), 'plan.md');
  assert.equal((plan.match(/^## Answers$/gm) || []).length, 1);
  const tail = plan.slice(plan.indexOf('## Answers'));
  assert.ok(lines(tail).includes(`- q1 ${Q1_TEXT} → orders_v2`), tail);
  assert.ok(lines(tail).includes(`- q2 ${Q2_TEXT} → Label nearest`), tail);
  const decisions = lines(readText(storyFolder(dir), 'decisions-log.md'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q1_TEXT} → orders_v2 (the person's answer at the plan gate)`), decisions.join('\n'));
  assert.ok(decisions.includes(`- [plan-gate] ${Q2_TEXT} → Label nearest (the person's answer at the plan gate)`), decisions.join('\n'));
  assert.equal(fs.existsSync(stub.record), false, 'no tracker move for a story');
  assert.equal(Object.keys(snapshot(dir)).some((f) => f.endsWith('progress.log')), false, 'no progress.log anywhere');
  assert.equal(fs.existsSync(path.join(storyFolder(dir), 'questions.json')), true);
});

test('ApproveStory_RefusesLikeAFeature', () => {
  // AC9: one fault per fixture, so a script with only the unanswered check cannot pass every case.
  const stub = stubAdapter();
  const refuse = (dir, pattern, notPattern) => {
    const before = snapshot(dir);
    const r = approveStory(dir, '--tracker-dir', stub.folder);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, pattern);
    if (notPattern) assert.doesNotMatch(r.out, notPattern);
    assert.deepEqual(snapshot(dir), before, 'nothing was written');
  };
  refuse(gateStory({ q1: 'orders', q2: null }), new RegExp(`^unanswered: q2 "${escapeRegExp(Q2_TEXT)}"$`, 'm'));
  refuse(gateStory({ q1: 'orders', q2: 'nearest', state: STORY_STATE('note: none') }), /gate not shown/, /unanswered:/);
  refuse(gateStory({ questions: [Q1('orders'), Q2_NO_RECOMMENDED()] }), /q2: no recommended option/, /unanswered:|gate not shown/);
  refuse(gateStory({ q1: 'orders', q2: 'nearest', state: null }), /no state/);

  const ok = gateStory({ q1: 'orders', q2: 'nearest' });
  assert.equal(approveStory(ok, '--tracker-dir', stub.folder).code, 0);
  const after = snapshot(ok);
  assert.ok(after[path.join('tasks', 'stories', '42', 'executor-state.md')].includes('plan-approved: yes'), 'companion: the first approve worked');
  const again = approveStory(ok, '--tracker-dir', stub.folder);
  assert.equal(again.code, 0, again.out);
  assert.ok(lines(again.out).includes('already approved 42'), again.out);
  assert.deepEqual(snapshot(ok), after, 'the second approve wrote nothing');
  assert.equal(fs.existsSync(stub.record), false, 'no tracker move in any story case');

  const both = run(ok, 'approve', '--feature', '123', '--story', '42');
  assert.equal(both.code, 2, both.out);
});

test('ApproveStory_HeaderLinesOnlyCountAboveTheFirstSection', () => {
  const stub = stubAdapter();
  // plan-approved: yes appears only in a section below the header: the plan is not approved.
  const below = gateStory({ q1: 'orders', q2: 'nearest', state: `${STORY_STATE()}\n## Notes\n\nplan-approved: yes\n` });
  const r = approveStory(below, '--tracker-dir', stub.folder);
  assert.equal(r.code, 0, r.out);
  assert.ok(lines(r.out).includes('approved 42'), r.out);
  const text = readText(storyFolder(below), 'executor-state.md');
  assert.match(text.split('## Red evidence')[0], /^plan-approved: yes$/m, 'the header line was the one changed');
  assert.match(text, /## Notes\n\nplan-approved: yes\n/, 'the section below is untouched');
  // gate-shown: yes appears only below the header: the gate was not shown.
  const gate = gateStory({ q1: 'orders', q2: 'nearest', state: `${STORY_STATE('note: none')}\n## Notes\n\ngate-shown: yes\n` });
  const g = approveStory(gate, '--tracker-dir', stub.folder);
  assert.equal(g.code, 1, g.out);
  assert.match(g.out, /gate not shown/);
});

test('Set_TestsKey_OnStoryLineAndChecked (AC2)', () => {
  const dir = home(AB);
  init(dir);
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', 'findings=2', 'tests=18/18').code, 0);
  const line = fs.readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('story 201:'));
  assert.match(line, /findings=2 tests=18\/18/, `tests comes right after findings: ${line}`);

  const before = fs.readFileSync(file, 'utf8');
  for (const bad of ['tests=19/18', 'tests=18', 'tests=a/b', 'tests=0/0']) {
    const r = run(dir, 'set', '--feature', '123', '--story', '201', bad);
    assert.equal(r.code, 1, `${bad}: ${r.out}`);
    assert.match(r.out, /bad tests value/, bad);
    assert.equal(fs.readFileSync(file, 'utf8').replace(/^updated:.*$/m, ''), before.replace(/^updated:.*$/m, ''), `${bad} changed the file`);
  }
});

// ── Pause needs the step-finished line (story 6j2Vj97wM9MgP5PR) ─────

const stepLines = (dir) => {
  const file = path.join(dir, 'tasks', 'features', '123', 'progress.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => / event=step /.test(l));
};

test('AC6 Set_ANewStepWritesOneLineNamingTheFinishedStep_TheSameStepWritesNone', () => {
  const dir = home(AB);
  init(dir);
  const set = (...pairs) => {
    const r = run(dir, 'set', '--feature', '123', '--story', '201', ...pairs);
    assert.equal(r.code, 0, r.out);
  };
  // The story has a step before anything is counted.
  set('status=running', 'step=code');
  const before = stepLines(dir).length;

  set('step=green');
  const lines = stepLines(dir).slice(before);
  assert.equal(lines.length, 1, `exactly one step line: ${JSON.stringify(stepLines(dir))}`);
  assert.match(lines[0], /^\[harness\] ts=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z feature=123 story=201 event=step phase=(planning|coding|testing|reviewing|shipping) detail="[^"]*code[^"]*"$/);

  set('step=green');
  set('findings=2');
  assert.equal(stepLines(dir).length, before + 1, 'saving the same step again, or another key, writes none');

  set('step=review');
  const next = stepLines(dir).slice(before + 1);
  assert.equal(next.length, 1, 'one more for the next change');
  assert.match(next[0], / story=201 .*detail="[^"]*(green|run the tests)[^"]*"$/, 'it names the step that finished');

  // A story that is done again has finished no step.
  set('step=done');
  const done = stepLines(dir).length;
  set('step=tests');
  assert.equal(stepLines(dir).length, done, `no line from done: ${JSON.stringify(stepLines(dir))}`);
});

const logText = (dir) => fs.readFileSync(path.join(dir, 'tasks', 'features', '123', 'progress.log'), 'utf8');

const writeLine = (dir, sid, event) => {
  const script = path.join(__dirname, '..', 'bin', 'progress.js');
  const r = spawnSync(process.execPath, [script, '--root', dir, '--feature', '123', sid, event, 'coding', 'x'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

test('Resume_ACommittedStoryWithNoStoryCommittedLine_GetsItOnce_AndTheSequenceIsRight', () => {
  const dir = home(AB);
  init(dir);
  const set = (...pairs) => assert.equal(run(dir, 'set', '--feature', '123', '--story', '201', ...pairs).code, 0);
  set('status=running', 'step=commit');
  writeLine(dir, '201', 'story-started');
  // As a run that was ended right after it saved the commit.
  set('status=committed', 'commit=abc1234', 'finished=2026-12-23T10:00:00Z', 'step=done');

  const first = run(dir, 'resume', '--feature', '123');
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /^logged 201: /m);
  assert.match(logText(dir), /^\[harness\] ts=2026-12-23T10:00:00Z feature=123 story=201 event=story-committed phase=shipping /m);

  const written = logText(dir);
  const second = run(dir, 'resume', '--feature', '123');
  assert.doesNotMatch(second.out, /^logged /m);
  assert.equal(logText(dir), written, 'a second resume writes nothing');

  writeLine(dir, '202', 'story-started');
  assert.equal(run(dir, 'sequence', '--feature', '123').out.trim(), 'ok');
});

// Story #6jFMG2jhrRmmHXr2.
const PROGRESS = path.join(__dirname, '..', 'bin', 'progress.js');
const owedLines = (out) => out.split(/\r?\n/).filter((l) => l.startsWith('ci-owed:')).sort();
const E2E_OWED = 'ci-owed: e2e = E2E (Node 20)';
const WIN_OWED = 'ci-owed: e2e-windows = Windows';

// Logs a CI event, to a Feature's log (`who` = ['--feature', '123', '-']) or a standalone run's (['42']).
function ciEvent(dir, who, event, detail) {
  const r = spawnSync(process.execPath, [PROGRESS, '--root', dir, ...who, event, 'testing', detail], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

// Records a suite run, as the run does it: `scope` is ['--feature', '123'] or ['--story', '42'].
function suiteRecord(dir, scope, ...args) {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'suite-runs.js'), 'record', '--root', dir, ...scope,
    '--suite', 'e2e', '--seconds', '0', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

// Recorded as did not run, the suite is owed no longer; --ci or a new wait owes it again.
function ranNowhere(dir, who, scope, owed) {
  const ciRecord = ['--ci', 'E2E (Node 20)'];
  const didNotRun = () => suiteRecord(dir, scope, '--did-not-run', 'the CI check ran nothing');
  didNotRun();
  assert.deepEqual(owed(), [], 'recorded as did not run');
  ciEvent(dir, who, 'ci-result', 'e2e; ran nothing; E2E (Node 20)');
  assert.deepEqual(owed(), [], 'a later result that did not pass changes nothing about that');
  suiteRecord(dir, scope, ...ciRecord);
  assert.deepEqual(owed(), [E2E_OWED], 'left to CI again');
  didNotRun();
  ciEvent(dir, who, 'ci-waiting', 'e2e; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED], 'waiting again');
  ciEvent(dir, who, 'ci-result', 'e2e; passed; E2E (Node 20)');
  suiteRecord(dir, scope, ...ciRecord);
  assert.deepEqual(owed(), [], 'recording --ci after the pass keeps it passed');
}

// Owed, then each result in turn; `owed()` reads what a resume prints.
function followsCi(dir, who, owed) {
  assert.deepEqual(owed(), [E2E_OWED, WIN_OWED], 'both suites are owed');
  ciEvent(dir, who, 'ci-waiting', 'e2e; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED, WIN_OWED], 'still owed while waiting');
  ciEvent(dir, who, 'ci-result', 'e2e-windows; passed; Windows');
  assert.deepEqual(owed(), [E2E_OWED], 'the longer-named suite passing does not clear e2e');
  ciEvent(dir, who, 'ci-result', 'e2e; failed; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED], 'a failed result clears nothing');
  ciEvent(dir, who, 'ci-result', 'e2e; ran nothing; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED], 'nor does a run of nothing');
  ciEvent(dir, who, 'ci-result', 'e2e; passed; E2E (Node 20)');
  assert.deepEqual(owed(), [], 'gone once CI passed');
  ciEvent(dir, who, 'ci-waiting', 'e2e; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED], 'waiting again after a new push: the earlier pass no longer counts');
  ciEvent(dir, who, 'ci-result', 'e2e; passed; E2E (Node 20)');
  assert.deepEqual(owed(), [], 'the new run passed');
  ciEvent(dir, who, 'ci-result', 'e2e; failed; E2E (Node 20)');
  assert.deepEqual(owed(), [E2E_OWED], 'a later failed result owes it again');
}

test('Resume_PrintsWhatCiOwes (AC3)', () => {
  const dir = home(AB);
  init(dir);
  forceApproved(dir);
  const owed = () => {
    const r = run(dir, 'resume', '--feature', '123');
    assert.equal(r.code, 0, r.out);
    return owedLines(r.out);
  };
  assert.deepEqual(owed(), [], 'nothing is owed until it is written');
  for (const line of [E2E_OWED, WIN_OWED]) {
    const r = run(dir, 'set', '--feature', '123', line.replace('ci-owed: ', 'ci-owed='));
    assert.equal(r.code, 0, r.out);
  }
  followsCi(dir, ['--feature', '123', '-'], owed);
  ciEvent(dir, ['--feature', '123', '-'], 'ci-result', 'e2e; passed; E2E (Node 20)');
  ciEvent(dir, ['--feature', '123', '-'], 'ci-waiting', 'e2e; E2E (Node 20)');
  ranNowhere(dir, ['--feature', '123', '-'], ['--feature', '123'], owed);
});

test('Set_CiOwed_OneLinePerSuite (AC3)', () => {
  const dir = home(AB);
  init(dir);
  const set = (pair) => run(dir, 'set', '--feature', '123', pair);
  for (const pair of ['ci-owed=e2e = Old', 'ci-owed=e2e-windows = Windows', 'ci-owed=E2E = New']) assert.equal(set(pair).code, 0);
  const lines = () => fs.readFileSync(path.join(dir, 'tasks', 'features', '123', 'feature-state.md'), 'utf8')
    .split(/\r?\n/).filter((l) => l.startsWith('ci-owed:')).sort();
  assert.deepEqual(lines(), ['ci-owed: E2E = New', 'ci-owed: e2e-windows = Windows'], 'the second line of a suite replaces the first');
});

test('Resume_PrintsWhatCiOwes_Standalone (AC3)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fstate-ci-'));
  const folder = path.join(dir, 'tasks', 'stories', '42');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'executor-state.md'), `# Executor state — story 42\n\nstep: done\n${E2E_OWED}\n${WIN_OWED}\n`);
  const owed = () => {
    const r = run(dir, 'resume', '--story', '42');
    assert.equal(r.code, 0, r.out);
    return owedLines(r.out);
  };
  followsCi(dir, ['42'], owed);
  ciEvent(dir, ['42'], 'ci-waiting', 'e2e; E2E (Node 20)');
  ranNowhere(dir, ['42'], ['--story', '42'], owed);
});

// run-report.js splits a decisions line at its " → ", so approve writes only that one.
test('Approve_AnArrowInAQuestionOrAnswer_IsStoredAsAHyphenArrow', () => {
  const dir = gateFeature({ questions: [{ ...Q1({ custom: 'rename total → amount' }), text: 'Map old→new how?' }] });
  assert.equal(approve(dir, '--tracker-dir', stubAdapter().folder).code, 0);
  assert.ok(lines(readText(featureFolder(dir), 'decisions-log.md'))
    .includes("- [plan-gate] Map old->new how? → rename total -> amount (the person's answer at the plan gate)"));
  assert.ok(lines(readText(featureFolder(dir), 'plan.md')).includes('- q1 Map old->new how? → rename total -> amount'));
});
