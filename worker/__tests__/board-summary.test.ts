// The worst dot, the open count and the counts by lane, per project and for all. Expected values are written by hand:
// stuck, then needs you, working, PR, waiting, done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import { upNextView } from '../lib/up-next-view.js';
import { MINUTE, T0, addFeature, atStep, emptyProject, question } from './board-world.js';
import { cleanup, gitFixtureProject, ownFolder, tempHome } from './helpers.js';
import { writeProjectsFile } from './sse.js';

const counts = (needsYou: number, upNext: number, running: number, inPr: number, merged: number) =>
  ({ needsYou, upNext, running, inPr, merged, parked: 0 });

test('worst dot and open count per project (AC2, AC6)', async () => {
  const stuck = emptyProject('stuck');
  const asks = emptyProject('asks');
  const working = emptyProject('working');
  const pr = gitFixtureProject('in-pr', false);
  const waiting = gitFixtureProject('merged-today', true);
  const done = gitFixtureProject('merged-today', true);
  const nothing = emptyProject('nothing');
  const projects = [
    { id: 'stuck', path: stuck }, { id: 'asks', path: asks }, { id: 'working', path: working },
    { id: 'pr', path: pr.folder }, { id: 'waiting', path: waiting.folder }, { id: 'done', path: done.folder },
  ];
  try {
    const asking = { stories: atStep('code'), questions: [question('q1', 'Which?')] };
    addFeature(stuck, 'a', { stories: [{ sid: 's10', status: 'stuck' }] });
    addFeature(stuck, 'b', asking);
    addFeature(stuck, 'c', { stories: atStep('code') });
    addFeature(asks, 'a', asking);
    addFeature(asks, 'b', { stories: atStep('code') });
    addFeature(asks, 'gate', { approved: false });
    addFeature(working, 'a', { stories: atStep('code') });
    addFeature(working, 'b', {});
    addFeature(pr.folder, 'ready', {});
    addFeature(waiting.folder, 'ready', {});

    const board = await buildBoard(projects, { now: new Date(T0 + 5 * MINUTE), workerRuns: new Set() });
    assert.deepEqual(board.projects, [
      { id: 'stuck', path: stuck, dot: 'stuck', open: 3, counts: counts(2, 0, 3, 0, 0) },
      { id: 'asks', path: asks, dot: 'ask', open: 3, counts: counts(2, 1, 2, 0, 0) },
      { id: 'working', path: working, dot: 'live', open: 2, counts: counts(0, 1, 1, 0, 0) },
      { id: 'pr', path: pr.folder, dot: 'pr', open: 2, counts: counts(0, 1, 0, 1, 0) },
      { id: 'waiting', path: waiting.folder, dot: 'hollow', open: 1, counts: counts(0, 1, 0, 0, 1) },
      { id: 'done', path: done.folder, dot: 'done', open: 0, counts: counts(0, 0, 0, 0, 1) },
    ]);
    assert.deepEqual(board.all, { dot: 'stuck', open: 11, counts: counts(4, 4, 6, 1, 2) });

    const none = await buildBoard([{ id: 'nothing', path: nothing }], { now: new Date(T0), workerRuns: new Set() });
    assert.deepEqual(none.all, { dot: 'done', open: 0, counts: counts(0, 0, 0, 0, 0) }, 'nothing at all');

    // Two days on, the merged one is completed, which is not open.
    const later = await buildBoard([{ id: 'waiting', path: waiting.folder }], { now: new Date(T0 + 48 * 60 * MINUTE), workerRuns: new Set() });
    assert.equal(later.completed.length, 1, 'companion: there is a completed card');
    assert.deepEqual(later.all, { dot: 'hollow', open: 1, counts: counts(0, 1, 0, 0, 0) });

    // Working is more urgent than a PR.
    addFeature(pr.folder, 'building', { stories: atStep('code') });
    ownFolder(pr.folder, 'feature/building-work');
    const both = await buildBoard([{ id: 'pr', path: pr.folder }], { now: new Date(T0 + 5 * MINUTE), workerRuns: new Set() });
    assert.deepEqual(both.all, { dot: 'live', open: 3, counts: counts(0, 1, 1, 1, 0) });
  } finally {
    cleanup(...[stuck, asks, working, pr.folder, waiting.folder, done.folder, nothing].map((f) => path.dirname(f)));
  }
});

test('parked Features are counted as parked, not in up next (AC8)', async () => {
  const project = emptyProject('proj');
  const home = tempHome();
  try {
    writeProjectsFile(home, [{ id: 'proj', path: project }]);
    addFeature(project, 'ready', {});
    addFeature(project, 'one', {});
    addFeature(project, 'two', {});
    const items = ['one', 'two'].map((fid) => ({ project: 'proj', fid, parked: true }));
    fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items }));
    const upNext = upNextView(home, { reasons: new Map(), notes: new Map() });
    const board = await buildBoard([{ id: 'proj', path: project }], { now: new Date(T0 + 5 * MINUTE), workerRuns: new Set(), upNext });
    const wanted = { ...counts(0, 1, 0, 0, 0), parked: 2 };
    assert.deepEqual([board.counts, board.all.counts, board.projects[0]?.counts], [wanted, wanted, wanted]);
  } finally {
    cleanup(path.dirname(home), path.dirname(project));
  }
});
