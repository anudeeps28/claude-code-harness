import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Bar, Board, BoardCard, Dot } from '../lib/board.js';
import {
  FIXTURE_TIME,
  cleanup,
  copyFixture,
  fixturesDir,
  git,
  gitFixtureProject,
  postJson,
  repoRoot,
  request,
  runBash,
  spawnWorker,
  tempHome,
  tempRepoWithBranch,
} from './helpers.js';
import { featureState, issueText } from './sse.js';

type Column = 'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';

const T0 = Date.parse(FIXTURE_TIME);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const none: ReadonlySet<string> = new Set();

function allCards(board: Board): BoardCard[] {
  return [...Object.values(board.columns).flat(), ...board.completed];
}

function cardsIn(board: Board, column: Column): readonly BoardCard[] {
  return column === 'completed' ? board.completed : board.columns[column];
}

interface Expected {
  readonly fid: string;
  readonly title: string;
  readonly column: Column;
  readonly status: string | RegExp;
  readonly dot: Dot;
  readonly bars: readonly Bar[];
  readonly storyTitles: readonly string[];
}

const TWO_EMPTY: readonly Bar[] = ['empty', 'empty'];
const WAITING = ['First story', 'Second story'];
const THREE = ['First story', 'Second story', 'Third story'];

// Every expectation is written here from DESIGN.md section 2 (status words, dots, story bar) and the fixture's files.
const CASES: ReadonlyArray<{ fixture: string; git?: 'open' | 'merged'; nowAfter: number } & Expected> = [
  { fixture: 'up-next', nowAfter: 5 * MINUTE, fid: 'fup', title: 'Up next feature', column: 'upNext', status: 'Approved · not in Up next', dot: 'hollow', bars: TWO_EMPTY, storyTitles: WAITING },
  { fixture: 'plan-gate', nowAfter: 5 * MINUTE, fid: 'fgate', title: 'Gate feature', column: 'needsYou', status: 'Plan gate', dot: 'ask', bars: TWO_EMPTY, storyTitles: WAITING },
  { fixture: 'running-terminal', nowAfter: 5 * MINUTE, fid: 'frun', title: 'Running feature', column: 'running', status: /^Building/, dot: 'live', bars: ['done', 'inProgress', 'empty'], storyTitles: THREE },
  { fixture: 'stuck', nowAfter: 5 * MINUTE, fid: 'fstuck', title: 'Stuck feature', column: 'needsYou', status: 'Stuck', dot: 'stuck', bars: ['done', 'stuck', 'empty'], storyTitles: THREE },
  { fixture: 'question', nowAfter: 5 * MINUTE, fid: 'fques', title: 'Question feature', column: 'needsYou', status: 'Question', dot: 'ask', bars: ['done', 'question', 'empty'], storyTitles: THREE },
  { fixture: 'in-pr', git: 'open', nowAfter: 2 * HOUR, fid: 'fpr', title: 'Shipped feature', column: 'inPr', status: /^PR/, dot: 'pr', bars: ['done', 'done'], storyTitles: WAITING },
  { fixture: 'merged-today', git: 'merged', nowAfter: 2 * HOUR, fid: 'fdone', title: 'Shipped feature', column: 'merged', status: 'Merged 2 h ago', dot: 'done', bars: ['done', 'done'], storyTitles: WAITING },
  { fixture: 'merged-old', git: 'merged', nowAfter: 3 * 24 * HOUR, fid: 'fold', title: 'Shipped feature', column: 'completed', status: /^Merged/, dot: 'done', bars: ['done', 'done'], storyTitles: WAITING },
];

test("each fixture lands in its column with DESIGN.md's status words (AC3)", async () => {
  for (const c of CASES) {
    const cleanups: string[] = [];
    try {
      let folder = path.join(fixturesDir, c.fixture);
      if (c.git) {
        const project = gitFixtureProject(c.fixture, c.git === 'merged');
        folder = project.folder;
        cleanups.push(path.dirname(folder));
      }
      const board = await buildBoard([{ id: c.fixture, path: folder }], { now: new Date(T0 + c.nowAfter), workerRuns: none });
      const label = `${c.fixture} (${c.column})`;
      const found = cardsIn(board, c.column).filter((card) => card.fid === c.fid);
      assert.equal(found.length, 1, `${label}: expected one card for ${c.fid} in ${c.column}`);
      const card = found[0] as BoardCard;
      assert.equal(card.project, c.fixture, `${label}: project`);
      assert.equal(card.title, c.title, `${label}: title`);
      if (typeof c.status === 'string') assert.equal(card.status, c.status, `${label}: status`);
      else assert.match(card.status, c.status, `${label}: status`);
      assert.equal(card.dot, c.dot, `${label}: dot`);
      assert.deepEqual(card.stories.map((s) => s.bar), c.bars, `${label}: story bars`);
      assert.deepEqual(card.stories.map((s) => s.title), c.storyTitles, `${label}: story titles`);
      assert.equal(card.stale, false, `${label}: not stale`);
      // One card per Feature: it is in no other column.
      assert.equal(allCards(board).length, 1, `${label}: the Feature is on the board once`);
      assert.deepEqual(board.warnings, [], `${label}: warnings`);
    } finally {
      cleanup(...cleanups);
    }
  }
});

test('counts and projects add up over two projects (AC3)', async () => {
  const board = await buildBoard(
    [
      { id: 'up-next', path: path.join(fixturesDir, 'up-next') },
      { id: 'plan-gate', path: path.join(fixturesDir, 'plan-gate') },
      { id: 'running-terminal', path: path.join(fixturesDir, 'running-terminal') },
    ],
    { now: new Date(T0 + 5 * MINUTE), workerRuns: none },
  );
  assert.deepEqual(board.counts, { needsYou: 1, upNext: 1, running: 1, inPr: 0, merged: 0 });
  assert.deepEqual(board.columns.upNext.map((c) => [c.project, c.fid]), [['up-next', 'fup']]);
  assert.deepEqual(board.columns.needsYou.map((c) => [c.project, c.fid]), [['plan-gate', 'fgate']]);
  assert.deepEqual(board.projects.map((p) => p.id), ['up-next', 'plan-gate', 'running-terminal']);
});

test('a quiet run is stale and a stuck story needs you (AC4)', async () => {
  const quietFor = async (minutes: number): Promise<Board> =>
    buildBoard([{ id: 'stale', path: path.join(fixturesDir, 'stale') }], { now: new Date(T0 + minutes * MINUTE), workerRuns: none });

  // The fixture's progress.log, feature phase.md and running story's phase.md are all stamped T0; `now` is passed in.
  const quiet = await quietFor(45);
  assert.equal(quiet.columns.running.length, 1, 'a quiet run stays in Running');
  const card = quiet.columns.running[0] as BoardCard;
  assert.equal(card.fid, 'fstale');
  assert.equal(card.stale, true);
  assert.equal(card.status, 'No new step for 45 min');
  assert.equal(quiet.columns.needsYou.length, 0);

  // Companion: the same files five minutes after the last step are not stale, so the test is about the clock.
  const fresh = await quietFor(5);
  assert.equal(fresh.columns.running[0]?.stale, false);
  const edge = await quietFor(29);
  assert.equal(edge.columns.running[0]?.stale, false, 'under 30 minutes is not stale');

  const stuck = await buildBoard([{ id: 'stuck', path: path.join(fixturesDir, 'stuck') }], { now: new Date(T0 + 5 * MINUTE), workerRuns: none });
  assert.equal(stuck.columns.needsYou.length, 1, 'a stuck story moves the Feature to Needs you');
  assert.equal(stuck.columns.needsYou[0]?.status, 'Stuck');
  assert.equal(stuck.columns.running.length, 0);
  // A held story shows as not started.
  assert.equal(stuck.columns.needsYou[0]?.stories[2]?.bar, 'empty');
});

test('an open question needs you; a broken questions.json is a warning (AC5)', async () => {
  const now = new Date(T0 + 5 * MINUTE);
  const folders: string[] = [];
  const copy = (): string => {
    const folder = copyFixture('question', 'question');
    folders.push(path.dirname(folder));
    return folder;
  };
  const questionsFile = (folder: string) => path.join(folder, 'tasks', 'features', 'fques', 'questions.json');
  try {
    const open = await buildBoard([{ id: 'question', path: copy() }], { now, workerRuns: none });
    assert.equal(open.columns.needsYou.length, 1, 'an open question puts the Feature in Needs you');
    assert.equal(open.columns.needsYou[0]?.status, 'Question');
    assert.deepEqual(open.columns.needsYou[0]?.stories.map((s) => s.bar), ['done', 'question', 'empty']);
    assert.equal(open.columns.running.length, 0);
    assert.deepEqual(open.warnings, []);

    // A broken file: not fatal, no question card, one warning that names the file.
    const broken = copy();
    fs.writeFileSync(questionsFile(broken), '{"questions": [');
    const brokenBoard = await buildBoard([{ id: 'question', path: broken }], { now, workerRuns: none });
    assert.equal(brokenBoard.columns.running.length, 1, 'the Feature is still on the board, in Running');
    assert.equal(brokenBoard.columns.running[0]?.fid, 'fques');
    assert.equal(brokenBoard.columns.needsYou.length, 0, 'no question card from a file that cannot be read');
    assert.equal(brokenBoard.warnings.length, 1, `warnings: ${JSON.stringify(brokenBoard.warnings)}`);
    assert.match(brokenBoard.warnings[0] ?? '', /questions\.json/);

    // A missing file is not a broken one: no question, and no warning.
    const missing = copy();
    fs.rmSync(questionsFile(missing));
    const missingBoard = await buildBoard([{ id: 'question', path: missing }], { now, workerRuns: none });
    assert.equal(missingBoard.columns.running.length, 1);
    assert.equal(missingBoard.columns.needsYou.length, 0);
    assert.deepEqual(missingBoard.warnings, []);

    // An answered question is not open.
    const answered = copy();
    const questions = JSON.parse(fs.readFileSync(questionsFile(answered), 'utf8')) as Array<Record<string, unknown>>;
    fs.writeFileSync(questionsFile(answered), JSON.stringify(questions.map((q) => ({ ...q, answer: 'home' }))));
    const answeredBoard = await buildBoard([{ id: 'question', path: answered }], { now, workerRuns: none });
    assert.equal(answeredBoard.columns.running.length, 1);
    assert.equal(answeredBoard.columns.needsYou.length, 0);
  } finally {
    cleanup(...folders);
  }
});

test('Up next takes tracker Features without a folder and says what they wait for (AC6)', async () => {
  const now = new Date(T0 + 5 * MINUTE);
  const only = await buildBoard([{ id: 'tracker-only', path: path.join(fixturesDir, 'tracker-only') }], { now, workerRuns: none });
  const byFid = new Map(only.columns.upNext.map((c) => [c.fid, c]));
  // Items 8 (a Task) and 9 (closed) are not Features to start. Item 12 has a folder: once. Item 13 has the same
  // title as 12's folder but a different id and no folder: its own card (de-duplicated by id, not by title).
  assert.deepEqual([...byFid.keys()].sort(), ['12', '13', '7']);
  assert.equal(only.columns.upNext.length, 3, 'each Feature appears once');
  assert.equal(byFid.get('7')?.title, 'Tracker feature');
  assert.equal(byFid.get('7')?.status, 'Needs a plan');
  assert.equal(byFid.get('7')?.dot, 'hollow');
  assert.deepEqual(byFid.get('7')?.stories, []);
  assert.equal(byFid.get('12')?.title, 'Folder title', 'the folder card, not a second card from the issue');
  assert.deepEqual(byFid.get('12')?.stories.map((s) => s.title), ['First story', 'Second story']);
  assert.equal(byFid.get('13')?.title, 'Folder title');
  assert.equal(only.columns.needsYou.length + only.columns.running.length + only.columns.inPr.length + only.columns.merged.length, 0);

  const blocked = await buildBoard([{ id: 'blocked-by', path: path.join(fixturesDir, 'blocked-by') }], { now, workerRuns: none });
  const waits = blocked.columns.upNext.find((c) => c.fid === '21');
  assert.equal(waits?.status, 'Starts after Base feature is merged');
  assert.equal(waits?.dot, 'hollow');
  assert.equal(blocked.columns.upNext.find((c) => c.fid === '20')?.status, 'Needs a plan');
  assert.equal(blocked.columns.upNext.length, 2);
});

test('a bad or unknown project id is refused (AC8)', async () => {
  const home = tempHome();
  const alpha = copyFixture('up-next', 'alpha');
  const beta = copyFixture('plan-gate', 'beta');
  const worker = await spawnWorker({ home });
  try {
    for (const folder of [alpha, beta]) {
      const added = await postJson(worker.port, '/api/projects', { path: folder });
      assert.equal(added.status, 201, added.text);
    }
    // Companion: with no filter the board holds both projects' cards, so the filters below have something to remove.
    const all = await request(worker.port, 'GET', '/api/board');
    assert.equal(all.status, 200, all.text);
    const everything = all.json as Board;
    assert.deepEqual(allCards(everything).map((c) => c.project).sort(), ['alpha', 'beta']);

    const traversal = await request(worker.port, 'GET', '/api/board?project=../x');
    assert.equal(traversal.status, 400, traversal.text);
    const encoded = await request(worker.port, 'GET', '/api/board?project=..%2Fx');
    assert.equal(encoded.status, 400, encoded.text);
    const dots = await request(worker.port, 'GET', '/api/board?project=..');
    assert.equal(dots.status, 400, dots.text);
    const empty = await request(worker.port, 'GET', '/api/board?project=');
    assert.equal(empty.status, 400, empty.text);
    const unknown = await request(worker.port, 'GET', '/api/board?project=nope');
    assert.equal(unknown.status, 404, unknown.text);

    const one = await request(worker.port, 'GET', '/api/board?project=alpha');
    assert.equal(one.status, 200, one.text);
    const board = one.json as Board;
    assert.deepEqual(allCards(board).map((c) => [c.project, c.fid]), [['alpha', 'fup']]);
    assert.deepEqual(board.projects.map((p) => p.id), ['alpha']);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(alpha), path.dirname(beta));
  }
});

// A Feature with its one story committed as `sha`, whose progress.log holds these run lines.
function writeRun(folder: string, fid: string, sha: string, events: readonly string[]): void {
  const dir = path.join(folder, 'tasks', 'features', fid);
  fs.mkdirSync(dir, { recursive: true });
  const story = `story s1: status=committed title=First story blockers= commit=${sha} attempts=1`;
  fs.writeFileSync(path.join(dir, 'feature-state.md'), featureState([story]).replace(/F1/g, fid));
  fs.writeFileSync(path.join(dir, 'progress.log'), events.map((e) => `[harness] ts=${FIXTURE_TIME} feature=${fid} event=${e} phase=shipping\n`).join(''));
}

test('AC9 finished without a PR stays until its task is closed', async () => {
  // The commits are not on main: nothing says the work is in.
  const { folder, sha } = tempRepoWithBranch({ '.gitignore': 'tasks/\n.claude/\n' }, false);
  const trackers = path.join(folder, '.claude', 'trackers');
  fs.cpSync(path.join(repoRoot, 'trackers', 'local'), path.join(trackers, 'active'), { recursive: true });
  fs.cpSync(path.join(repoRoot, 'trackers', 'lib'), path.join(trackers, 'lib'), { recursive: true });
  writeRun(folder, 'fdone', sha, ['run-started', 'run-finished']);
  writeRun(folder, 'fbare', sha, ['run-started', 'run-finished']);
  writeRun(folder, 'fagain', sha, ['run-started', 'run-finished', 'run-resumed']);
  const task = path.join(folder, 'tasks', 'issues', 'fdone.md');
  fs.mkdirSync(path.dirname(task), { recursive: true });
  fs.writeFileSync(task, issueText('fdone', 'Live feature'));
  const read = async () => {
    const board = await buildBoard([{ id: 'proj', path: folder }], { now: new Date(T0 + 5 * MINUTE), workerRuns: none });
    assert.deepEqual(board.columns.merged, [], 'nothing without a PR is merged');
    const where = (fid: string) =>
      Object.entries({ ...board.columns, completed: board.completed }).flatMap(([column, cards]) => cards.filter((c) => c.fid === fid).map((c) => [column, c.status]));
    return { where };
  };
  try {
    const waiting = [['needsYou', 'Finished, no PR · close its task to complete it']];
    const open = await read();
    assert.deepEqual(open.where('fdone'), waiting);
    const bare = open.where('fbare');
    assert.equal(bare[0]?.[0], 'needsYou', 'with no task file there is nothing to close: it stays');
    assert.match(String(bare[0]?.[1]), /no PR/i);
    assert.equal(open.where('fagain')[0]?.[0], 'running', 'a run resumed after it finished is not finished');

    fs.writeFileSync(task, fs.readFileSync(task, 'utf8').replace('state: open', 'state: open\nstatus: done'));
    assert.deepEqual((await read()).where('fdone'), waiting, 'status done is not closed');

    runBash(['.claude/trackers/active/close-issue.sh', 'fdone'], folder);
    const closed = await read();
    assert.equal(closed.where('fdone')[0]?.[0], 'completed');
    assert.equal(closed.where('fbare')[0]?.[0], 'needsYou');
  } finally {
    cleanup(path.dirname(folder));
  }
});

// Story 6jG5GQHcrpg29Qp2: a run that logged its finish and no PR is Merged when all its work is on main.
test('AC9 finished without a PR, and its work on main', async () => {
  const { folder, sha } = tempRepoWithBranch({ '.gitignore': 'tasks/\n.claude/\n' }, true);
  git(folder, ['checkout', '-q', '-b', 'feature/open']);
  git(folder, ['commit', '-q', '--allow-empty', '-m', 'Story: #s2']);
  const openSha = git(folder, ['rev-parse', 'HEAD']);
  git(folder, ['checkout', '-q', 'main']);
  writeRun(folder, 'fin', sha, ['run-started', 'run-finished']);
  writeRun(folder, 'fout', openSha, ['run-started', 'run-finished']);
  const state = path.join(folder, 'tasks', 'features', 'fout', 'feature-state.md');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('story s1:', 'story s2:'));
  for (const fid of ['fin', 'fout']) {
    assert.doesNotMatch(fs.readFileSync(path.join(folder, 'tasks', 'features', fid, 'progress.log'), 'utf8'), /pr-opened|PR/);
    const task = path.join(folder, 'tasks', 'issues', `${fid}.md`);
    fs.mkdirSync(path.dirname(task), { recursive: true });
    fs.writeFileSync(task, issueText(fid, 'Live feature'));
  }
  const where = async (fid: string) => {
    const board = await buildBoard([{ id: 'proj', path: folder }], { now: new Date(T0 + 5 * MINUTE), workerRuns: none });
    return Object.entries({ ...board.columns, completed: board.completed })
      .flatMap(([column, cards]) => cards.filter((c) => c.fid === fid).map((c) => [column, c.status]));
  };
  try {
    assert.deepEqual(await where('fin'), [['merged', 'Merged 5 min ago']]);
    assert.deepEqual(await where('fout'), [['needsYou', 'Finished, no PR · close its task to complete it']]);
    const task = path.join(folder, 'tasks', 'issues', 'fout.md');
    fs.writeFileSync(task, fs.readFileSync(task, 'utf8').replace('state: open', 'state: closed'));
    assert.equal((await where('fout'))[0]?.[0], 'completed');
  } finally {
    cleanup(path.dirname(folder));
  }
});

// Story 6j2VjCQ6VxJ3M6gR: the watchdog is for the worker's own runs.
test('AC5 terminal builds unchanged: a quiet one stays in Running, marked stale', async () => {
  const board = await buildBoard([{ id: 'stale', path: path.join(fixturesDir, 'stale') }], { now: new Date(T0 + 45 * MINUTE), workerRuns: none });
  const card = board.columns.running[0];
  assert.ok(card, 'the quiet terminal build is in Running');
  assert.deepEqual([card.fid, card.dot, card.stale, card.readOnly], ['fstale', 'live', true, true]);
  assert.match(card.status, /^No new step for \d+ min$/);
  assert.deepEqual(board.columns.needsYou, []);
});

test('a Feature with an open PR and an open question needs the person', async () => {
  const project = gitFixtureProject('in-pr', false);
  try {
    const now = new Date(T0 + 2 * HOUR);
    const placed = async () => allCards(await buildBoard([{ id: 'in-pr', path: project.folder }], { now, workerRuns: none }));
    const before = await buildBoard([{ id: 'in-pr', path: project.folder }], { now, workerRuns: none });
    assert.deepEqual(before.columns.inPr.map((c) => c.fid), ['fpr'], 'companion: with no question the card is in In PR');
    const asked = [{ id: 'pause-1', text: 'The CI check never appeared. What now?', answer: null, options: [] }];
    fs.writeFileSync(path.join(project.folder, 'tasks', 'features', 'fpr', 'questions.json'), JSON.stringify(asked));
    const after = await buildBoard([{ id: 'in-pr', path: project.folder }], { now, workerRuns: none });
    assert.deepEqual(after.columns.needsYou.map((c) => [c.fid, c.status, c.dot]), [['fpr', 'Question', 'ask']]);
    assert.equal((await placed()).length, 1, 'one card, in one column');
  } finally {
    cleanup(path.dirname(project.folder));
  }
});
