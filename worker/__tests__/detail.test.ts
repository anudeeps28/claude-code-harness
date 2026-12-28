import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { allGone } from './control-helpers.js';
import { addQuestion, atGate, question } from './gate-helpers.js';
import { git, makeFolder, tempDir, tempHome, request, cleanup } from './helpers.js';
import { startOn, getDetail, featureDir, cleanAll } from './detail-helpers.js';
import type { Detail } from './detail-helpers.js';
import { runEvents, runProject, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { built, cardOf, cardSaying, eventually, queue, STOPPED } from './queue-helpers.js';
import { RUNNING_S1 } from './sse.js';
import { recordedLines } from './stub.js';
import { emit, INIT, MODEL, result, said, sessionState, STAY, subAgentSaid } from './turn-helpers.js';
import { featureDetail } from '../lib/detail.js';

const S1_SUBJECT = 'Story S1: add alpha';
const S2_SUBJECT = 'Story S2: add beta';
const MAIN_SUBJECT = 'main moved on';

// main -> base; feature/F1-x -> two story commits; main then moves. The Feature's saved files are untracked.
function featureRepo(): string {
  const folder = makeFolder(tempDir('worker-detail-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, 'base.txt'), 'base\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'base commit']);
  git(folder, ['checkout', '-q', '-b', 'feature/F1-x']);
  fs.writeFileSync(path.join(folder, 'alpha.txt'), 'alpha\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', S1_SUBJECT]);
  fs.writeFileSync(path.join(folder, 'beta.txt'), 'beta\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', S2_SUBJECT]);
  git(folder, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(folder, 'later.txt'), 'later\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', MAIN_SUBJECT]);
  return folder;
}

test('detail returns branch, started, story titles and commits from the saved files (AC1)', async () => {
  const folder = featureRepo();
  // The commits written into the file are the real ones: their ids are only known now.
  const sha1 = git(folder, ['rev-parse', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', 'feature/F1-x']);
  const dir = featureDir(folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'feature-state.md'),
    [
      '# Feature state - F1',
      '',
      'feature: F1',
      'title: Detail feature',
      'plan-approved: yes',
      'base: main',
      'feature-branch: feature/F1-x',
      'phase: coding',
      'updated: 2026-12-10T10:00:00Z',
      'gate-shown: yes',
      '',
      '## Stories',
      '',
      `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1 started=2026-12-05T03:21:00Z finished=2026-12-05T03:40:00Z`,
      `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1 started=2026-12-05T03:41:00Z finished=2026-12-05T04:02:00Z`,
      '',
    ].join('\n'),
  );
  // The first run-started wins over a later one, and over claim.md, which is only the fallback.
  fs.writeFileSync(
    path.join(dir, 'progress.log'),
    [
      '[harness] ts=2026-12-05T03:20:00Z feature=F1 event=run-started phase=planning',
      '[harness] ts=2026-12-05T03:21:00Z feature=F1 story=S1 event=story-started phase=coding',
      '[harness] ts=2026-12-09T09:00:00Z feature=F1 event=run-started phase=coding',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(dir, 'claim.md'), 'claimed: 2026-12-07T00:00:00Z\n');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const detail = await getDetail(worker);
    assert.equal(detail.fid, 'F1');
    assert.equal(detail.title, 'Detail feature');
    assert.equal(detail.branch, 'feature/F1-x');
    assert.equal(detail.base, 'main');
    assert.equal(detail.started, '2026-12-05T03:20:00Z');
    assert.deepEqual(
      detail.stories.map((s) => ({ sid: s.sid, title: s.title, status: s.status, commit: s.commit, started: s.started, finished: s.finished })),
      [
        { sid: 'S1', title: 'Add alpha', status: 'committed', commit: sha1, started: '2026-12-05T03:21:00Z', finished: '2026-12-05T03:40:00Z' },
        { sid: 'S2', title: 'Add beta', status: 'committed', commit: sha2, started: '2026-12-05T03:41:00Z', finished: '2026-12-05T04:02:00Z' },
      ],
    );
    const commits = JSON.stringify(detail.commits);
    assert.ok(commits.includes(S1_SUBJECT), `commits hold the first story's subject: ${commits}`);
    assert.ok(commits.includes(S2_SUBJECT), `commits hold the second story's subject: ${commits}`);
    // base..branch: the commit made on main after branching is not the Feature's.
    assert.ok(!commits.includes(MAIN_SUBJECT), `commits do not hold main's own commit: ${commits}`);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('AC2 the detail gives the gate and every question, answered ones too', async () => {
  const folder = runProject('proj', {});
  // Approved with everything answered, then a build asks one more: all through the harness's own scripts.
  atGate(folder, 'F1', [question('q1', 'First?', 'plan')]);
  const script = (name: string, ...args: string[]) =>
    execFileSync(process.execPath, [path.join(folder, '.claude', 'skills', 'implement', 'bin', name), ...args, '--feature', 'F1', '--root', folder], { stdio: 'pipe' });
  script('questions.js', 'answer', '--question', 'q1', '--option', 'b');
  script('feature-state.js', 'approve');
  addQuestion(folder, 'F1', question('pause-1', 'Second?', 'pause'));
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const detail = (await getDetail(worker)) as Detail & { gate?: unknown; questions?: unknown };
    assert.deepEqual(detail.gate, { shown: true, approved: true, unanswered: ['pause-1'], needsRevision: false, canApprove: false });
    assert.deepEqual(detail.questions, [
      { id: 'q1', kind: 'plan', text: 'First?', options: question('q1', 'First?').options, answer: 'b' },
      { id: 'pause-1', kind: 'pause', text: 'Second?', options: question('pause-1', 'Second?').options, answer: null },
    ]);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('bad or unknown ids are refused (AC7)', async () => {
  const folder = featureRepo();
  const dir = featureDir(folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'feature-state.md'), 'feature: F1\ntitle: T\nbase: main\nfeature-branch: feature/F1-x\n\n## Stories\n\n');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    // The companion: the route exists and a good request is answered, so the refusals below are the route's own.
    const good = await request(worker.port, 'GET', '/api/features/proj/F1');
    assert.equal(good.status, 200, `a valid project and fid answer 200: ${good.text}`);
    // Raw paths with http.request: nothing normalises the dots away before they reach the worker.
    const dotsProject = await request(worker.port, 'GET', '/api/features/..%2F/F1');
    assert.equal(dotsProject.status, 400, 'an encoded ../ project id is refused with 400');
    const dotsFid = await request(worker.port, 'GET', '/api/features/proj/..');
    assert.equal(dotsFid.status, 400, 'a .. feature id is refused with 400');
    const noProject = await request(worker.port, 'GET', '/api/features/nope/F1');
    assert.equal(noProject.status, 404, 'an unknown project is 404');
    const noFeature = await request(worker.port, 'GET', '/api/features/proj/F99');
    assert.equal(noFeature.status, 404, 'an unknown feature is 404');
    for (const reply of [dotsProject, dotsFid, noProject, noFeature]) {
      assert.equal(typeof (reply.json as { error?: unknown } | null)?.error, 'string', 'each refusal is JSON {"error": ...}');
    }
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

// ── Review round 1 ──────────────────────────────────────────────────────────

interface Commit {
  readonly sha: string;
  readonly subject: string;
  readonly story?: string;
}

const INTERFACE_KEYS = ['activity', 'agents', 'base', 'branch', 'card', 'changes', 'commits', 'contextUsed', 'featureLine', 'fid', 'gate', 'plan', 'questions', 'readOnly', 'started', 'stories', 'tests', 'title', 'todo', 'warnings'];

function stateText(header: Readonly<Record<string, string>>, stories: readonly string[]): string {
  const base: Record<string, string> = { feature: 'F1', title: 'Detail feature', 'plan-approved': 'yes', base: 'main', 'feature-branch': 'feature/F1-x', phase: 'coding', 'gate-shown': 'yes' };
  const merged = { ...base, ...header };
  return [...Object.entries(merged).map(([k, v]) => `${k}: ${v}`), '', '## Stories', '', ...stories, ''].join('\n');
}

function writeState(folder: string, header: Readonly<Record<string, string>>, stories: readonly string[]): void {
  const dir = featureDir(folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'feature-state.md'), stateText(header, stories));
}

const commitsOf = (detail: Detail): Commit[] => detail.commits as Commit[];

test('a hostile base or branch is refused: no git option is applied, only the saved commits are listed (AC4)', async () => {
  const folder = featureRepo();
  const sha1 = git(folder, ['rev-parse', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', 'feature/F1-x']);
  const out = tempDir('worker-option-');
  // The directory the option would write into already exists, so a applied --output would really create a file.
  fs.mkdirSync(path.join(out, 'x..refs', 'heads'), { recursive: true });
  const stories = [
    `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1`,
    `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1`,
  ];
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const cases = [
      { base: `--output=${out}/x`, branch: 'y', refused: '--output' },
      { base: '-n1', branch: 'feature/F1-x', refused: '-n1' },
      { base: 'main', branch: 'x;touch pwned', refused: 'x;touch pwned' },
    ];
    for (const c of cases) {
      writeState(folder, { base: c.base, 'feature-branch': c.branch }, stories);
      const detail = await getDetail(worker);
      assert.deepEqual(fs.readdirSync(path.join(out, 'x..refs', 'heads')), [], `${c.refused}: no option wrote a file`);
      const shas = commitsOf(detail).map((x) => x.sha);
      assert.equal(shas.length, 2, `${c.refused}: commits hold only the two saved story commits: ${JSON.stringify(detail.commits)}`);
      assert.ok(shas.every((s) => sha1.startsWith(s) || sha2.startsWith(s)), `${c.refused}: every commit is a saved one: ${JSON.stringify(shas)}`);
      assert.ok(!JSON.stringify(detail.commits).includes(MAIN_SUBJECT), `${c.refused}: nothing came from git log`);
      assert.equal(detail.changes, null, `${c.refused}: no changes`);
      assert.ok(detail.warnings.some((w) => w.includes(c.refused)), `${c.refused}: a warning names the refused ref: ${JSON.stringify(detail.warnings)}`);
    }
    assert.deepEqual(fs.readdirSync(path.join(out, 'x..refs', 'heads')), [], 'the --output option wrote no file');
    assert.deepEqual(fs.readdirSync(out), ['x..refs'], 'nothing else was created beside it');
    for (const dir of [folder, path.dirname(folder), process.cwd()]) assert.equal(fs.existsSync(path.join(dir, 'pwned')), false, `no pwned file in ${dir}`);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the detail has exactly the Interface keys; a deleted branch gives changes null and a warning with the reason (AC1)', async () => {
  const folder = featureRepo();
  writeState(folder, {}, ['story S1: status=pending title=Add alpha blockers= attempts=0']);
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const live = await getDetail(worker);
    assert.deepEqual(Object.keys(live).sort(), INTERFACE_KEYS, 'the keys are the 20 of the Interface');
    assert.ok(live.changes !== null, 'the branch exists: changes are there');
    assert.equal(live.contextUsed, null, 'a Feature with no run of this worker has no context count');

    git(folder, ['branch', '-D', 'feature/F1-x']);
    const gone = await getDetail(worker);
    assert.deepEqual(Object.keys(gone).sort(), INTERFACE_KEYS, 'no changesReason or other extra key, even without the branch');
    assert.equal(gone.changes, null, 'a deleted branch gives changes null');
    assert.ok(gone.warnings.some((w) => w.includes('feature/F1-x') && /exist|gone|missing|deleted/i.test(w)), `a warning gives the reason: ${JSON.stringify(gone.warnings)}`);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test("the detail gives the board's card and the tests of the story that finished last, null when none has a count (AC1, AC3)", async () => {
  const folder = featureRepo();
  const sha1 = git(folder, ['rev-parse', '--short', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', '--short', 'feature/F1-x']);
  const stories = (first: string, second: string, third = '') => [
    `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1${first}`,
    `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1${second}`,
    `story S3: status=pending title=Add gamma blockers=S2 attempts=0${third}`,
  ];
  const early = ' finished=2026-10-06T10:25:30Z';
  const late = ' finished=2026-10-06T11:00:00Z';
  // The story listed first finished last; the one with no count finished later still and is passed over.
  writeState(folder, {}, stories(` tests=4150/4151${late}`, ` tests=217/217${early}`, ' finished=2026-10-06T11:10:00Z'));
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const testsNow = async () => ((await getDetail(worker)) as Detail & { tests?: unknown }).tests;
    const detail = (await getDetail(worker)) as Detail & { card?: unknown; tests?: unknown };
    // The helper adds the name of the column the card was found in.
    const { column, ...card } = (await cardOf(worker.port, 'proj', 'F1')) as unknown as Record<string, unknown>;
    assert.equal(column, 'upNext', 'the board holds the card');
    assert.deepEqual(detail.card, card);
    assert.deepEqual(detail.tests, { passed: 4150, total: 4151 });

    writeState(folder, {}, stories(` tests=4150/4151${early}`, ` tests=217/217${late}`));
    assert.deepEqual(await testsNow(), { passed: 217, total: 217 }, 'the later finish wins');
    writeState(folder, {}, stories(` tests=4150/4151${late}`, ` tests=217/217${late}`));
    assert.deepEqual(await testsNow(), { passed: 217, total: 217 }, 'equal times: the later in the file');
    writeState(folder, {}, stories(` tests=4150/4151${late}`, ' tests=217/217'));
    assert.deepEqual(await testsNow(), { passed: 217, total: 217 }, 'a time missing: the later in the file');
    writeState(folder, {}, stories(' tests=4150/4151', ` tests=217/217${early}`));
    assert.deepEqual(await testsNow(), { passed: 217, total: 217 }, 'a time missing: the later in the file');

    writeState(folder, {}, stories(` tests=217/217${early}`, late));
    assert.deepEqual(await testsNow(), { passed: 217, total: 217 }, 'a story with no count is passed over');
    writeState(folder, {}, stories('', ''));
    assert.equal(await testsNow(), null);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('readOnly follows the board: false with no run, true for a run the worker did not start (AC1)', async () => {
  const folder = featureRepo();
  writeState(folder, { 'plan-approved': 'no', 'gate-shown': 'no' }, ['story S1: status=pending title=Add alpha blockers= attempts=0', 'story S2: status=pending title=Add beta blockers=S1 attempts=0']);
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    assert.equal((await getDetail(worker)).readOnly, false, 'a Feature that has not run is not read-only');
    writeState(folder, {}, ['story S1: status=running step=code title=Add alpha blockers= attempts=1', 'story S2: status=pending title=Add beta blockers=S1 attempts=0']);
    assert.equal((await getDetail(worker)).readOnly, true, 'a run started from a terminal is read-only');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('an unreadable plan.md is a warning naming plan.md, not an empty plan in silence (AC1)', { skip: process.platform === 'win32' ? 'chmod 000 does not block reads on Windows' : process.getuid?.() === 0 ? 'running as root: chmod 000 does not block reads' : false }, async () => {
  const folder = featureRepo();
  writeState(folder, {}, ['story S1: status=pending title=Add alpha blockers= attempts=0']);
  const plan = path.join(featureDir(folder), 'plan.md');
  fs.writeFileSync(plan, '# Plan\n');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    assert.ok(!(await getDetail(worker)).warnings.some((w) => w.includes('plan.md')), 'a readable plan.md gives no warning about it');
    fs.chmodSync(plan, 0o000);
    const detail = await getDetail(worker);
    assert.equal(detail.plan.text, '', 'the unreadable plan has no text');
    assert.ok(detail.warnings.some((w) => w.includes('plan.md')), `a warning names plan.md: ${JSON.stringify(detail.warnings)}`);
  } finally {
    fs.chmodSync(plan, 0o644);
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('a feature-worktree outside the project is not used: git runs in the project (AC6)', async () => {
  const folder = featureRepo();
  // Another repo with the same branch name and different work.
  const other = makeFolder(tempDir('worker-other-'), 'elsewhere');
  git(other, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(other, 'o.txt'), 'o\n');
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', 'other base']);
  git(other, ['checkout', '-q', '-b', 'feature/F1-x']);
  fs.writeFileSync(path.join(other, 'foreign.txt'), 'foreign\n');
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', 'foreign work']);
  const plain = tempDir('worker-plain-');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const targets = [other, path.relative(folder, other), plain];
    for (const target of targets) {
      writeState(folder, { 'feature-worktree': target }, ['story S1: status=pending title=Add alpha blockers= attempts=0']);
      const detail = await getDetail(worker);
      const changes = detail.changes as { files: { path: string }[] } | null;
      assert.deepEqual(changes?.files.map((f) => f.path).sort(), ['alpha.txt', 'beta.txt'], `${target}: the changes are the project's`);
      const subjects = commitsOf(detail).map((c) => c.subject).sort();
      assert.deepEqual(subjects, [S1_SUBJECT, S2_SUBJECT], `${target}: the commits are the project's`);
    }
  } finally {
    await worker.stop();
    cleanAll(folder, home);
    cleanAll(other, tempHome());
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

test('a story commit saved as 7 characters matches git\'s longer %h: each commit once, with its subject (AC1)', async () => {
  const folder = featureRepo();
  git(folder, ['config', 'core.abbrev', '12']);
  const sha1 = git(folder, ['rev-parse', '--short=7', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', '--short=7', 'feature/F1-x']);
  writeState(folder, {}, [
    `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1`,
    `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1`,
  ]);
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const commits = commitsOf(await getDetail(worker));
    assert.equal(commits.length, 2, `each commit appears once: ${JSON.stringify(commits)}`);
    const byStory = (sid: string) => commits.filter((c) => c.story === sid);
    assert.deepEqual(byStory('S1').map((c) => c.subject), [S1_SUBJECT], 'S1 once, with its subject');
    assert.deepEqual(byStory('S2').map((c) => c.subject), [S2_SUBJECT], 'S2 once, with its subject');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('started falls back to claim.md; commits are entries with their story link (AC1)', async () => {
  const folder = featureRepo();
  const sha1 = git(folder, ['rev-parse', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', 'feature/F1-x']);
  writeState(folder, {}, [
    `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1`,
    `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1`,
  ]);
  const dir = featureDir(folder);
  // A log with other events but no run-started.
  fs.writeFileSync(path.join(dir, 'progress.log'), '[harness] ts=2026-12-05T03:21:00Z feature=F1 story=S1 event=story-started phase=coding\n');
  fs.writeFileSync(path.join(dir, 'claim.md'), 'session: s\nclaimed: 2026-12-07T00:00:00Z\n');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const detail = await getDetail(worker);
    assert.equal(detail.started, '2026-12-07T00:00:00Z', 'started is the claim time when the log has no run-started');
    const short = (sha: string) => git(folder, ['rev-parse', '--short', sha]);
    const sorted = [...commitsOf(detail)].sort((a, b) => a.subject.localeCompare(b.subject));
    assert.deepEqual(sorted, [
      { sha: short(sha1), subject: S1_SUBJECT, story: 'S1' },
      { sha: short(sha2), subject: S2_SUBJECT, story: 'S2' },
    ]);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('an unreadable claim.md is a warning naming claim.md, not a silent empty started (AC1)', { skip: process.platform === 'win32' ? 'chmod 000 does not block reads on Windows' : process.getuid?.() === 0 ? 'running as root: chmod 000 does not block reads' : false }, async () => {
  const folder = featureRepo();
  writeState(folder, {}, ['story S1: status=pending title=Add alpha blockers= attempts=0']);
  const claim = path.join(featureDir(folder), 'claim.md');
  fs.writeFileSync(claim, 'session: s\nclaimed: 2026-12-07T00:00:00Z\n');
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    assert.equal((await getDetail(worker)).started, '2026-12-07T00:00:00Z', 'a readable claim.md gives started');
    fs.chmodSync(claim, 0o000);
    const detail = await getDetail(worker);
    assert.equal(detail.started, '', 'the unreadable claim gives no started');
    assert.ok(detail.warnings.some((w) => w.includes('claim.md')), `a warning names claim.md: ${JSON.stringify(detail.warnings)}`);
  } finally {
    fs.chmodSync(claim, 0o644);
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('readOnly is false for a run the worker started (workerRuns holds the fid) and true otherwise (AC1)', async () => {
  const folder = featureRepo();
  writeState(folder, {}, ['story S1: status=running step=code title=Add alpha blockers= attempts=1']);
  try {
    const project = { id: 'proj', path: folder };
    assert.equal((await featureDetail(project, 'F1', { workerRuns: new Set() })).readOnly, true, 'a run nobody here started is read-only');
    assert.equal((await featureDetail(project, 'F1', { workerRuns: new Set(['proj/F2']) })).readOnly, true, 'another Feature\'s run does not count');
    assert.equal((await featureDetail(project, 'F1', { workerRuns: new Set(['proj/F1']) })).readOnly, false, 'a run the worker started is not read-only');
  } finally {
    cleanup(path.dirname(folder));
  }
});

// ── Context used (story 6j2VjCQ6VxJ3M6gR) ───────────────────────────────────

const running = () => ({ proj: runProject('proj', { F1: { story: RUNNING_S1 } }) });

const contextOf = async (rig: Rig): Promise<unknown> => (await getDetail(rig.worker)).contextUsed;

// Waits until the context count of F1 holds `tokens`; returns it.
const contextWith = (rig: Rig, tokens: number): Promise<unknown> =>
  eventually(async () => {
    const now = (await contextOf(rig)) as { tokens?: number } | null | undefined;
    return now?.tokens === tokens ? now : undefined;
  }, `the detail counts ${tokens} tokens`);

// Input and both cache counts make the context; output does not.
const usage = (input: number, written: number, read: number) => ({
  input_tokens: input, cache_creation_input_tokens: written, cache_read_input_tokens: read, output_tokens: 700,
});

test('AC3 context used is the latest count of the orchestrator over its window, and null until both are known', async () => {
  const windows = { [MODEL]: { contextWindow: 200000 }, 'claude-helper-1': { contextWindow: 1000000 } };
  const script = [
    { claim: true },
    { gate: 'open' },
    ...emit(INIT, sessionState('running'), said('one', usage(10000, 40000, 100000))),
    { gate: 'two' },
    ...emit(said('two', usage(2000, 22000, 100000)), subAgentSaid('sub', usage(5000, 75000, 100000)), result('two', windows), sessionState('idle')),
    { gate: 'three' },
    ...emit(INIT, sessionState('running'), said('three', usage(3000, 7000, 120000))),
    STAY,
  ];
  const rig = await startRig({ stub: { script }, projects: running() });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await queue(rig, 'proj', 'F1');
    await eventually(() => (rig.stub.runs().length === 1 ? true : undefined), 'F1 is built');
    const stream = await rig.stream('proj', 'F1');
    rig.stub.signal('open');
    await eventually(() => runEvents(stream).find((e) => e['text'] === 'one'), 'the first message has arrived');
    assert.equal(await contextOf(rig), null, 'the window is not known yet');

    rig.stub.signal('two');
    assert.deepEqual(await contextWith(rig, 124000), { percent: 62, tokens: 124000, window: 200000 });

    // Before the next turn has ended.
    rig.stub.signal('three');
    assert.deepEqual(await contextWith(rig, 130000), { percent: 65, tokens: 130000, window: 200000 });
    stream.close();

    // The program has gone: the last counts stay, until the worker restarts.
    const run = await built(rig, 'F1');
    process.kill(run.pid, 'SIGKILL');
    await allGone([run.pid], 'the program is gone');
    await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);
    assert.deepEqual(await contextOf(rig), { percent: 65, tokens: 130000, window: 200000 });
    await rig.worker.stop();
    next = await rig.again();
    assert.equal((await getDetail(next)).contextUsed, null);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC3 context used from the recorded counts of a real run, a sub-agent with larger counts left out', async () => {
  const recorded = recordedLines();
  const larger = subAgentSaid('sub', usage(5000, 200000, 300000));
  const lines = [...recorded.slice(0, -1), larger, recorded[recorded.length - 1], sessionState('idle')];
  const rig = await startRig({ stub: { lines, script: [STAY] }, projects: running() });
  try {
    await queue(rig, 'proj', 'F1');
    // Read by hand from fixtures/claude-stream.jsonl: the orchestrator's last message is 2 + 178 + 21142 tokens, and
    // its model's window is 1000000.
    assert.deepEqual(await contextWith(rig, 21322), { percent: 2, tokens: 21322, window: 1000000 });
  } finally {
    await rig.dispose();
  }
});

// The run merges origin's base branch into the Feature branch before the PR; the local main stays old.
test("detail after a merge of main lists only the Feature's commits and changes", async () => {
  const folder = featureRepo();
  const sha1 = git(folder, ['rev-parse', 'feature/F1-x~1']);
  const sha2 = git(folder, ['rev-parse', 'feature/F1-x']);
  const root = tempDir('worker-origin-');
  const bare = path.join(root, 'origin.git');
  const other = path.join(root, 'other');
  git(root, ['init', '-q', '--bare', '-b', 'main', bare]);
  git(folder, ['remote', 'add', 'origin', bare]);
  git(folder, ['push', '-q', 'origin', 'main']);
  git(root, ['clone', '-q', bare, other]);
  fs.writeFileSync(path.join(other, 'incoming.txt'), 'from another feature\n');
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', 'another feature landed']);
  git(other, ['push', '-q', 'origin', 'main']);
  git(folder, ['fetch', '-q', 'origin']);
  git(folder, ['checkout', '-q', 'feature/F1-x']);
  git(folder, ['merge', '-q', '--no-ff', '-m', 'merge main', 'origin/main']);
  git(folder, ['checkout', '-q', 'main']);
  writeState(folder, {}, [
    `story S1: status=committed title=Add alpha blockers= commit=${sha1} attempts=1`,
    `story S2: status=committed title=Add beta blockers=S1 commit=${sha2} attempts=1`,
  ]);
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const detail = await getDetail(worker);
    const subjects = commitsOf(detail).map((c) => c.subject);
    assert.ok(subjects.includes(S1_SUBJECT) && subjects.includes(S2_SUBJECT), `the story commits are listed: ${JSON.stringify(subjects)}`);
    assert.ok(!subjects.includes('another feature landed') && !subjects.includes(MAIN_SUBJECT), `main's commits are not: ${JSON.stringify(subjects)}`);
    const changes = detail.changes as { files: { path: string }[]; patch: string };
    assert.deepEqual(changes.files.map((f) => f.path).sort(), ['alpha.txt', 'beta.txt'], "only the Feature's files changed");
    assert.ok(!changes.patch.includes('from another feature'), "main's text is not in the patch");
  } finally {
    await worker.stop();
    cleanAll(folder, home);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
