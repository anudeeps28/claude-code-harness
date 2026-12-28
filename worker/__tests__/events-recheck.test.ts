// The once-a-minute check of the event hub: what no watched file tells of. The minute runs on node:test's false
// timers; the files, git and the board are real, and the board's own clock is set by the test.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import { createEventHub } from '../lib/events.js';
import type { EventHub } from '../lib/events.js';
import type { Project } from '../lib/projects.js';
import { cleanup, git, gitFixtureProject } from './helpers.js';
import { SseParser, addFeature, featureState, featureStatePath, now, tempProject, PENDING_S1 } from './sse.js';
import * as world from './board-world.js';

const MINUTE = 60_000;
// Real time, for a board to be built and sent. Only a failing test waits this long.
const BUILD_LIMIT_MS = 15_000;
const QUIET_MS = 500;

// setTimeout is faked here, so the waiting goes by the real clock, turn by turn.
async function until(done: () => boolean, what: string): Promise<void> {
  const limit = now() + BUILD_LIMIT_MS;
  while (!done()) {
    if (now() > limit) assert.fail(`${what} (not seen within ${BUILD_LIMIT_MS} ms)`);
    await new Promise((r) => setImmediate(r));
  }
}

async function aWhile(): Promise<void> {
  const end = now() + QUIET_MS;
  while (now() < end) await new Promise((r) => setImmediate(r));
}

interface Watched {
  readonly hub: EventHub;
  // Every `event: board`, the greeting first.
  readonly boards: () => readonly Board[];
  readonly frames: () => readonly string[];
  // How often the board has been built.
  readonly built: () => number;
  readonly connect: () => Promise<PassThrough>;
}

async function watched(
  projects: () => readonly Project[],
  run: (w: Watched) => Promise<void>,
  clock: () => number = Date.now,
): Promise<void> {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let built = 0;
  const hub = createEventHub({
    board: () => {
      built += 1;
      return buildBoard(projects(), { now: new Date(clock()), workerRuns: new Set() });
    },
  });
  const parser = new SseParser();
  const streams: PassThrough[] = [];
  const connect = async () => {
    const stream = new PassThrough();
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => parser.push(chunk, now()));
    streams.push(stream);
    await hub.addClient(stream);
    await until(() => parser.frames.length > 0, 'the greeting');
    return stream;
  };
  try {
    await run({
      hub,
      connect,
      built: () => built,
      frames: () => parser.frames.map((f) => f.event),
      boards: () => parser.frames.filter((f) => f.event === 'board').map((f) => f.data as Board),
    });
  } finally {
    hub.close();
    for (const stream of streams) stream.destroy();
    mock.timers.reset();
  }
}

// A minute passes, and the check's board arrives.
async function nextBoard(w: Watched, what: string): Promise<Board> {
  const before = w.boards().length;
  mock.timers.tick(MINUTE);
  await until(() => w.boards().length > before, what);
  await aWhile();
  assert.equal(w.boards().length, before + 1, `${what}: one board`);
  return w.boards()[before] as Board;
}

// A minute passes, the check builds the board and sends nothing.
async function quietMinute(w: Watched): Promise<void> {
  const [builds, frames] = [w.built(), w.frames().length];
  mock.timers.tick(MINUTE);
  await until(() => w.built() > builds, 'the minute check built the board');
  await aWhile();
  assert.equal(w.frames().length, frames, 'a check that finds nothing new sends nothing');
}

const fids = (board: Board) => world.allCards(board).map((c) => `${c.project}/${c.fid}`).sort();

test('a gone card, a git merge and a gone project send the board again (AC4)', async () => {
  const plain = tempProject('plain', [PENDING_S1]);
  addFeature(plain, 'F2', [PENDING_S1]);
  const other = tempProject('other', [PENDING_S1]);
  const repo = gitFixtureProject('in-pr', false);
  let projects: readonly Project[] = [
    { id: 'plain', path: plain }, { id: 'other', path: other }, { id: 'repo', path: repo.folder },
  ];
  try {
    await watched(() => projects, async (w) => {
      await w.connect();
      const greeting = w.boards()[0] as Board;
      assert.deepEqual(fids(greeting), ['other/F1', 'plain/F1', 'plain/F2', 'repo/fpr']);
      assert.equal(world.columnOf(greeting, 'fpr'), 'inPr');

      fs.rmSync(path.join(plain, 'tasks', 'features', 'F2'), { recursive: true });
      assert.deepEqual(fids(await nextBoard(w, 'the board without the gone card')), ['other/F1', 'plain/F1', 'repo/fpr']);

      // Undated, so the merge is of this moment. Nothing under tasks/ changes.
      git(repo.folder, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature/work'], false);
      assert.equal(world.columnOf(await nextBoard(w, 'the board after the merge'), 'fpr'), 'merged');

      projects = projects.filter((p) => p.id !== 'other');
      const without = await nextBoard(w, 'the board without the gone project');
      assert.deepEqual(without.projects.map((p) => p.id), ['plain', 'repo']);
      assert.deepEqual(fids(without), ['plain/F1', 'repo/fpr']);
    });
  } finally {
    cleanup(path.dirname(plain), path.dirname(other), path.dirname(repo.folder));
  }
});

test('a run gone quiet and an ageing time send the board again (AC4)', async () => {
  const folder = world.emptyProject('proj');
  let clock = world.T0 + 5 * world.MINUTE;
  world.addFeature(folder, 'quiet', { stories: world.atStep('code') });
  const repo = gitFixtureProject('merged-today', true);
  try {
    await watched(() => [{ id: 'proj', path: folder }, { id: 'repo', path: repo.folder }], async (w) => {
      await w.connect();
      const greeting = w.boards()[0] as Board;
      assert.equal(world.cardOf(greeting, 'quiet').stale, false);
      assert.equal(world.cardOf(greeting, 'fdone').line, 'Merged 5 min ago');

      clock = world.T0 + 42 * world.MINUTE;
      const later = await nextBoard(w, 'the board with the quiet run');
      assert.equal(world.cardOf(later, 'quiet').line, 'No new step for 42 min');

      clock = world.T0 + 120 * world.MINUTE;
      assert.equal(world.cardOf(await nextBoard(w, 'the board two hours on'), 'fdone').line, 'Merged 2 h ago');
    }, () => clock);
  } finally {
    cleanup(path.dirname(folder), path.dirname(repo.folder));
  }
});

test('quiet checks send nothing, nor does one after a change that was already sent (AC4)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  try {
    await watched(() => [{ id: 'proj', path: folder }], async (w) => {
      await w.connect();
      await quietMinute(w);
      await quietMinute(w);

      // A change of the card alone goes out as its own event; the check then has nothing else to tell.
      fs.writeFileSync(featureStatePath(folder), featureState([PENDING_S1]).replace('title: Live feature', 'title: New name'));
      w.hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
      mock.timers.tick(150);
      await until(() => w.frames().includes('feature'), 'the feature event');
      await quietMinute(w);
      assert.equal(w.boards().length, 1, 'only the greeting');
    });
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('the board is checked only while someone is connected (AC4)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const minutes = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      mock.timers.tick(MINUTE);
      await aWhile();
    }
  };
  try {
    await watched(() => [{ id: 'proj', path: folder }], async (w) => {
      await minutes(3);
      assert.equal(w.built(), 0, 'nobody has connected');
      const stream = await w.connect();
      await quietMinute(w);
      stream.destroy();
      await until(() => w.hub.clientCount() === 0, 'the client to be dropped');
      const builds = w.built();
      await minutes(3);
      assert.equal(w.built(), builds, 'nobody is connected any more');
    });
  } finally {
    cleanup(path.dirname(folder));
  }
});
