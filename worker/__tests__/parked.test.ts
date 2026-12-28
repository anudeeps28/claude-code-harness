// A parked Feature: in no column, asking for nothing, counting the stories saved in git (story 6jFMvcrqW9R5jr3R).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Board, BoardCard } from '../lib/board.js';
import { upNextView } from '../lib/up-next-view.js';
import type { LiveView } from '../lib/watchdog.js';
import { addFeature, addIssue, atStep, emptyProject, question } from './board-world.js';
import type { UpNextView } from '../lib/up-next-view.js';
import { EMPTY_UP_NEXT } from '../lib/up-next-view.js';
import { cleanup, tempHome } from './helpers.js';
import { branchOf, branchPrs, feature, gitAt, mergeCommit, pr, repo, save, settles, worktree } from './proof-helpers.js';
import { writeProjectsFile } from './sse.js';

// The board as it is in JSON, so that a list this version may not have is read without a type for it.
interface Shown {
  readonly columns: Readonly<Record<string, readonly BoardCard[]>>;
}

const parkedEntry = (fid: string, more: Readonly<Record<string, unknown>> = {}) => ({ project: 'proj', fid, parked: true, ...more });

interface World {
  readonly project: string;
  readonly queue: (items: readonly object[]) => void;
  readonly board: (live?: ReadonlyMap<string, LiveView>) => Promise<Shown>;
}

async function inWorld(project: string, run: (world: World) => Promise<void>): Promise<void> {
  const home = tempHome();
  try {
    writeProjectsFile(home, [{ id: 'proj', path: project }]);
    await run({
      project,
      queue: (items) => fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items })),
      board: async (live) => {
        const view = upNextView(home, { reasons: new Map(), notes: new Map() });
        const board: Board = await buildBoard([{ id: 'proj', path: project }], {
          now: new Date(), workerRuns: new Set(live?.keys() ?? []), upNext: view, ...(live === undefined ? {} : { live }),
        });
        return JSON.parse(JSON.stringify(board)) as Shown;
      },
    });
  } finally {
    cleanup(path.dirname(home), path.dirname(project));
  }
}

// The names of the board's lists that hold a card of the Feature.
const listsOf = (board: Shown, fid: string): readonly string[] =>
  Object.entries(board.columns).filter(([, cards]) => cards.some((c) => c.fid === fid)).map(([name]) => name);

function cardIn(board: Shown, list: string, fid: string): BoardCard {
  const found = (board.columns[list] ?? []).find((c) => c.fid === fid);
  assert.ok(found, `${fid} is in "${list}"; it is in: ${listsOf(board, fid).join(', ') || 'none'}`);
  return found;
}

test('a parked Feature is in no column (AC6)', async () => {
  const project = repo();
  // A real branch with its own folder and a save, which alone would put it in Running.
  feature(project, 'F1', { stories: ['S1', 'S2'] });
  save(project, branchOf('F1'), 'S1');
  worktree(project, branchOf('F1'));
  // Merged work beats the place in the queue.
  feature(project, 'F2', { stories: ['T1'] });
  save(project, branchOf('F2'), 'T1');
  mergeCommit(project, branchOf('F2'));
  await inWorld(project, async (world) => {
    assert.deepEqual(listsOf(await world.board(), 'F1'), ['running'], 'companion: before it is parked');
    world.queue([parkedEntry('F1'), parkedEntry('F2')]);
    const board = await world.board();
    assert.deepEqual(listsOf(board, 'F1'), ['parked']);
    const card = cardIn(board, 'parked', 'F1');
    assert.deepEqual([card.lane, card.position, card.control, card.need], ['parked', null, 'parked', null]);
    assert.deepEqual(listsOf(board, 'F2'), ['merged'], 'merged work puts it in that column instead');
  });
});

test("an entry's line counts the stories saved in git, not the marks in the file (AC7)", async () => {
  const project = repo();
  const stories = ['S1', 'S2', 'S3', 'S4', 'S5'];
  feature(project, 'F1', { stories });
  for (const sid of ['S1', 'S2', 'S3']) save(project, branchOf('F1'), sid);
  await inWorld(project, async (world) => {
    world.queue([parkedEntry('F1')]);
    const card = cardIn(await world.board(), 'parked', 'F1');
    const words = 'Parked by you · 3 of 5 stories done';
    assert.deepEqual([card.status, card.line], [words, words]);
    assert.deepEqual(card.stories.map((s) => s.bar), ['done', 'done', 'done', 'empty', 'empty']);
  });
});

test('one parked before it had a plan says "no plan yet" (AC7)', async () => {
  const project = emptyProject('proj');
  // One with no folder at all, only its task; one with a folder and no story.
  addIssue(project, 'bare', 'Bare feature');
  addIssue(project, 'unplanned', 'Unplanned feature');
  addFeature(project, 'unplanned', { title: 'Unplanned feature', approved: false, gateShown: false, stories: [] });
  await inWorld(project, async (world) => {
    world.queue([parkedEntry('bare', { kind: 'plan' }), parkedEntry('unplanned', { kind: 'plan' })]);
    const board = await world.board();
    const lines = ['bare', 'unplanned'].map((fid) => cardIn(board, 'parked', fid).line);
    assert.deepEqual(lines, ['Parked by you · no plan yet', 'Parked by you · no plan yet']);
  });
});

// What each case asks before it is parked, and how it is set up.
const ASKING: ReadonlyArray<{ readonly what: string; readonly kind: string; readonly add: (project: string) => void }> = [
  { what: 'an open question', kind: 'question', add: (p) => addFeature(p, 'F1', { stories: atStep('code'), questions: [question('q1', 'Which?')] }) },
  { what: 'a stuck story', kind: 'stuck', add: (p) => addFeature(p, 'F1', { stories: [{ sid: 's10', status: 'stuck' }] }) },
  { what: 'a plan gate', kind: 'planGate', add: (p) => addFeature(p, 'F1', { approved: false, plan: '# Plan\n' }) },
];

for (const { what, kind, add } of ASKING) {
  test(`a parked Feature asks for nothing: ${what} (AC10)`, async () => {
    const project = emptyProject('proj');
    add(project);
    await inWorld(project, async (world) => {
      assert.equal(cardIn(await world.board(), 'needsYou', 'F1').need?.kind, kind, 'companion: it asks before it is parked');
      world.queue([parkedEntry('F1')]);
      const board = await world.board();
      assert.equal(cardIn(board, 'parked', 'F1').need, null);
      assert.deepEqual(listsOf(board, 'F1'), ['parked']);
      // Resumed: it has its number again and what it asked.
      world.queue([{ project: 'proj', fid: 'F1', resume: true }]);
      assert.equal(cardIn(await world.board(), 'upNext', 'F1').need?.kind, kind, 'after Resume it asks again');
    });
  });
}

test('a parked Feature asks for nothing: a run that waits (AC10)', async () => {
  const project = emptyProject('proj');
  addFeature(project, 'F1', { stories: atStep('code') });
  await inWorld(project, async (world) => {
    const live = new Map<string, LiveView>([['proj/F1', { kind: 'waiting', lastMessage: 'Shall I go on?' }]]);
    assert.equal(cardIn(await world.board(live), 'needsYou', 'F1').lastMessage, 'Shall I go on?', 'companion');
    world.queue([parkedEntry('F1')]);
    const board = await world.board(live);
    const card = cardIn(board, 'parked', 'F1');
    assert.deepEqual([card.need, card.lastMessage], [null, null]);
    assert.deepEqual(listsOf(board, 'F1'), ['parked']);
  });
});

test('a parked Feature asks for nothing: two stories left (AC10)', async () => {
  const project = repo();
  feature(project, 'F1', { stories: ['S1', 'S2', 'S3', 'S4', 'S5'] });
  for (const sid of ['S1', 'S2', 'S3']) save(project, branchOf('F1'), sid);
  mergeCommit(project, branchOf('F1'));
  feature(project, 'F2', { stories: ['T1'] });
  addIssue(project, 'F1', 'Feature F1');
  addIssue(project, 'F2', 'Feature F2', ['F1']);
  gitAt(project, ['status']);
  await inWorld(project, async (world) => {
    assert.match(cardIn(await world.board(), 'needsYou', 'F1').need?.text ?? '', /2 stories left/, 'companion: it asks before it is parked');
    world.queue([parkedEntry('F1')]);
    const board = await world.board();
    assert.equal(cardIn(board, 'parked', 'F1').need, null);
    assert.deepEqual(listsOf(board, 'F1'), ['parked']);
  });
});

// F2 has started although F1, which it waits for, is not finished.
function addWaiter(project: string): void {
  addFeature(project, 'F2', { title: 'Dark mode', stories: atStep('code') });
  addIssue(project, 'F1', 'Sign-in');
  addIssue(project, 'F2', 'Dark mode', ['F1']);
}

test('a parked Feature keeps its words and notes when one that waits for it has started (AC7)', async () => {
  const project = emptyProject('proj');
  addFeature(project, 'F1', { title: 'Sign-in', stories: atStep('code') });
  addWaiter(project);
  const lock = path.join(project, 'left.lock');
  fs.writeFileSync(lock, '');
  const home = tempHome();
  try {
    writeProjectsFile(home, [{ id: 'proj', path: project }]);
    fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items: [parkedEntry('F1')] }));
    fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs: [{
      project: 'proj', fid: 'F1', run: '00000000-0000-4000-8000-000000000001', pid: 2 ** 30, state: 'ended', control: 'parked',
      locks: [lock], leftOn: ['process 1234'],
    }] }));
    const upNext = upNextView(home, { reasons: new Map(), notes: new Map() });
    const board = await buildBoard([{ id: 'proj', path: project }], { now: new Date(), workerRuns: new Set(), upNext });
    const card = board.columns.parked.find((c) => c.fid === 'F1');
    assert.equal(card?.line, 'Dark mode has started already · Parked by you · 1 of 3 stories done · git lock left behind: left.lock · '
      + 'This program may still be running: process 1234. It could not be proven to be part of this run, so it was left on.');
    assert.deepEqual(card?.started?.map((s) => s.fid), ['F2']);
  } finally {
    cleanup(path.dirname(home), path.dirname(project));
  }
});

test('a resumed build that waits in line says when it resumes, when one that waits for it has started (AC9)', async () => {
  const project = emptyProject('proj');
  addFeature(project, 'F1', { title: 'Sign-in', stories: atStep('code') });
  addWaiter(project);
  await inWorld(project, async (world) => {
    world.queue([{ project: 'proj', fid: 'F1', resume: true }]);
    const card = cardIn(await world.board(), 'upNext', 'F1');
    assert.equal(card.line, 'Dark mode has started already · Resumes at the next free slot');
  });
});

test('one with an open PR keeps the PR beside when it resumes, when one that waits for it has started (AC9)', async () => {
  const project = repo();
  feature(project, 'F1', { stories: ['S1'] });
  const head = save(project, branchOf('F1'), 'S1');
  branchPrs(project).set(branchOf('F1'), [pr(41, 'open', head)]);
  addWaiter(project);
  await inWorld(project, async (world) => {
    world.queue([{ project: 'proj', fid: 'F1', resume: true }]);
    await settles(async () => (await world.board()).columns['inPr']?.find((c) => c.fid === 'F1')?.line,
      'Dark mode has started already · PR #41 · Resumes at the next free slot', 'the In PR card');
  });
});

// The app reads these words to decide whether Park can be pressed (desktop's ParkButton), so they are held exactly.
interface Stopped {
  readonly what: string;
  readonly make: () => string;
  readonly view: Partial<UpNextView>;
  readonly words: string;
}

const STOPPED_CARDS: readonly Stopped[] = [
  {
    what: 'holds a slot',
    make: () => {
      const project = emptyProject('proj');
      addFeature(project, 'F1', { title: 'Sign-in', stories: atStep('code') });
      return project;
    },
    view: { stopped: new Map([['proj/F1', undefined]]) },
    words: 'Stopped before it finished · holds a slot · start it again',
  },
  {
    what: 'holds none',
    // Its PR was closed without a merge, and its slot was given back.
    make: () => {
      const project = repo();
      feature(project, 'F1', { stories: ['S1'] });
      const head = save(project, branchOf('F1'), 'S1');
      branchPrs(project).set(branchOf('F1'), [pr(41, 'closed', head)]);
      return project;
    },
    view: { freed: new Set(['proj/F1']) },
    words: 'Stopped before it finished · start it again · PR #41 was closed without merging',
  },
];

const lineOf = async (project: string, view: Partial<UpNextView>): Promise<string | undefined> => {
  const board = await buildBoard([{ id: 'proj', path: project }], {
    now: new Date(), workerRuns: new Set(['proj/F1']), upNext: { ...EMPTY_UP_NEXT, ...view },
  });
  return board.columns.needsYou.find((c) => c.fid === 'F1')?.line;
};

for (const { what, make, view, words } of STOPPED_CARDS) {
  test(`the line of a stopped build that ${what} is the words the app reads (AC12)`, async () => {
    const project = make();
    try {
      await settles(() => lineOf(project, view), words, what);
    } finally {
      cleanup(path.dirname(project));
    }
  });

  test(`it keeps those words when one that waits for it has started: ${what} (AC12)`, async () => {
    const project = make();
    addWaiter(project);
    try {
      await settles(() => lineOf(project, view), `Dark mode has started already · ${words}`, what);
    } finally {
      cleanup(path.dirname(project));
    }
  });
}

// The line of a running build is its step words and then, here, the closed PR: only the step words give way.
test('a running build keeps what follows its step when one that waits for it has started (AC9)', async () => {
  const project = repo();
  feature(project, 'F1', { stories: ['S1', 'S2'] });
  const head = save(project, branchOf('F1'), 'S1');
  branchPrs(project).set(branchOf('F1'), [pr(7, 'closed', head)]);
  const view = { starting: new Set(['proj/F1']) };
  // Its run is on and has nothing of its own to say.
  const live = new Map<string, LiveView>([['proj/F1', { kind: 'busy' }]]);
  const line = async (): Promise<string | undefined> => {
    const board = await buildBoard([{ id: 'proj', path: project }], {
      now: new Date(), workerRuns: new Set(['proj/F1']), upNext: { ...EMPTY_UP_NEXT, ...view }, live,
    });
    return board.columns.running.find((c) => c.fid === 'F1')?.line;
  };
  try {
    await settles(line, 'Story 2 · building · PR #7 was closed without merging', 'companion: before one that waits for it has started');
    addWaiter(project);
    await settles(line, 'Dark mode has started already · PR #7 was closed without merging', 'the running card');
  } finally {
    cleanup(path.dirname(project));
  }
});

test("a waiting run's current story is amber, as a question's is (AC2)", async () => {
  const project = emptyProject('proj');
  addFeature(project, 'F1', { stories: atStep('code') });
  await inWorld(project, async (world) => {
    const card = cardIn(await world.board(new Map([['proj/F1', { kind: 'waiting', lastMessage: 'Shall I?' }]])), 'needsYou', 'F1');
    assert.deepEqual(card.stories.map((s) => s.bar), ['done', 'question', 'empty']);
  });
});
