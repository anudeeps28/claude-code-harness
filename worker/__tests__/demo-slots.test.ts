// Demo step 1 (story 6j2VRh5Jr3ChMJM2): one slot, two approved Features, one after the other from the new main (AC2, AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, git } from './helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import { addOrigin, board, built, cardOf, cardSaying, finish, finishingScript, lookedAt, queue, READY, runOf } from './queue-helpers.js';

test('AC2 slots 1: the second starts only after the first ends, from the new main', async () => {
  const project = runProject('proj', { F1: {}, F2: {}, F3: {} });
  const origin = addOrigin(project);
  const before = origin.push('before.txt');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  rig.stub.noteOthers();
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    assert.equal(first.head, before, 'the first build starts from the origin\'s main');
    await queue(rig, 'proj', 'F2');
    await cardSaying(rig.worker.port, 'proj', 'F2', READY);
    assert.deepEqual(await lookedAt(rig, 'proj', project, 'F3'), ['F2'], 'the scheduler has looked at the second and left it in Up next');
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 1 });
    // origin moves while the first is still building.
    const during = origin.push('during.txt');
    assert.equal(runOf(rig, 'F2'), undefined, 'the second waits for the slot');

    finish(rig, 'F1');
    const second = await built(rig, 'F2');
    assert.equal(second.alive.includes(first.pid), false, 'the second started only after the first program was gone');
    assert.equal(second.head, during, 'and from the main pulled for it');
    assert.equal(git(project, ['rev-parse', 'main']), during);
    assert.ok(git(project, ['log', '--format=%H', 'main']).includes(during));
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC4 Ready, with its number and the slots', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  // A tracker item with no plan: it gets another word, and no number.
  writeTask(project, '7', 'Not planned yet');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 0, total: 1 });
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    assert.equal(await queue(rig, 'proj', 'F2'), 1, 'the first one has left Up next');
    const card = await cardSaying(rig.worker.port, 'proj', 'F2', READY);
    assert.deepEqual([card.column, card.position], ['upNext', 1]);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 1 });
    const unplanned = await cardOf(rig.worker.port, 'proj', '7');
    assert.deepEqual([unplanned.column, unplanned.status, unplanned.position], ['upNext', 'Needs a plan', null]);
  } finally {
    await rig.dispose();
  }
});
