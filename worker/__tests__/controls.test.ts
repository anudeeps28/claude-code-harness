// Stop now, Resume, Park, the process tree, other sessions' claims and a restart (story 6j2Vj97wM9MgP5PR: AC2-AC5, AC7, AC8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { cleanup, request } from './helpers.js';
import { claimFeature, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { board, built, cardSaying, eventually, finish, finishingScript, queue, queueItems, READY, runOf, STOPPED } from './queue-helpers.js';
import { DONE } from './step-helpers.js';
import {
  accepted, building, card, dirtyWorktree, featureState, gone, HOLDING, messageOf, newRun, PARKED_AT_CODE, PAUSED,
  PAUSING_AT_CODE, pids, refused, RESUMES, running, saveStep, sessionOf, snapshot, textOf, until,
} from './control-helpers.js';
import type { Action } from './control-helpers.js';
import { isAlive } from './stub.js';

const claimHolder = (project: string, fid: string): string | undefined => /^session: (\S+)/m.exec(textOf(project, fid, 'claim.md'))?.[1];

test('AC2 stop now ends the build at once, and resume redoes that step', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [first] = await running(rig, 'F1');
    assert.ok(first && isAlive(first.pid), 'the build is in the middle of the step');
    await accepted(port, 'F1', 'stop');
    await gone(first.pid);
    assert.equal((await until(port, 'F1', 'paused', PAUSED)).column, 'running');
    assert.match(textOf(project, 'F1', 'feature-state.md'), /^story S1: status=running step=code /m, 'the step is not finished');
    assert.doesNotMatch(textOf(project, 'F1', 'progress.log'), /event=step/);
    assert.match(featureState(project, ['resume', '--feature', 'F1']), /^restart S1: from step code$/m);

    const before = pids(rig);
    await accepted(port, 'F1', 'resume');
    const again = await newRun(rig, 'F1', before);
    assert.equal(messageOf(rig, again), '/implement --resume F1');
    assert.match(textOf(project, 'F1', 'feature-state.md'), /^story S1: status=running step=code /m);
  } finally {
    await rig.dispose();
  }
});

test('AC3 resume sends /implement --resume in a new session, in the slot it kept, with no busy claim', async () => {
  const project = building(['F1', 'F2']);
  const rig = await startRig({ stub: HOLDING, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [first] = await running(rig, 'F1');
    assert.ok(first);
    await queue(rig, 'proj', 'F2');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    await cardSaying(port, 'proj', 'F2', READY);
    assert.deepEqual((await board(port)).slots, { inUse: 1, total: 1 }, 'the paused build keeps the slot');
    assert.equal(claimHolder(project, 'F1'), sessionOf(first), 'the ended session still holds the claim, a fresh one');

    const before = pids(rig);
    const answer = await accepted(port, 'F1', 'resume');
    assert.equal(answer.control, null);
    const again = await newRun(rig, 'F1', before);
    assert.equal(messageOf(rig, again), '/implement --resume F1');
    assert.equal(again.argv.includes('--resume'), false, `not the old conversation: ${again.argv.join(' ')}`);
    assert.notEqual(sessionOf(again), sessionOf(first));
    assert.equal(rig.stub.claimOutput(again.pid).trim(), 'free', 'the claim does not refuse the new session');
    assert.equal(claimHolder(project, 'F1'), sessionOf(again));
    assert.equal(runOf(rig, 'F2'), undefined, 'it did not give its slot away');
    assert.equal((await card(port, 'F2')).position, 1);
  } finally {
    await rig.dispose();
  }
});

test('AC4 park frees the slot and leaves the worktree; un-park puts it last in Up next, and it waits for a slot', async () => {
  const project = building(['F1', 'F2', 'F3']);
  const worktree = dirtyWorktree(project, 'F1');
  const rig = await startRig({ stub: { script: [{ claim: true }, ...finishingScript()] }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [first] = await running(rig, 'F1');
    assert.ok(first);
    await queue(rig, 'proj', 'F2');
    const before = snapshot(worktree);
    assert.match(JSON.stringify(before), /half a file/, 'the worktree holds work that is not committed');

    const answer = await accepted(port, 'F1', 'park');
    assert.deepEqual([answer.status, answer.control], [PAUSING_AT_CODE, 'pausing']);
    assert.ok(isAlive(first.pid), 'like Pause, it lets the step finish');
    assert.equal(runOf(rig, 'F2'), undefined, 'the slot is not free yet');
    saveStep(project, 'F1', 'green');
    const parked = await until(port, 'F1', 'parked');
    // The step a resume starts at: the saved step= is now green.
    assert.equal(parked.status, 'Parked by you · run the tests');
    assert.deepEqual([parked.column, parked.position], ['upNext', null]);
    await gone(first.pid);
    await newRun(rig, 'F2');
    assert.deepEqual(snapshot(worktree), before);
    assert.deepEqual((await board(port)).slots, { inUse: 1, total: 1 }, 'only the other one holds a slot');
    assert.equal((await queueItems(port)).find((i) => i.fid === 'F1')?.position, null);

    await queue(rig, 'proj', 'F3');
    const seen = pids(rig);
    await accepted(port, 'F1', 'resume');
    const waiting = await cardSaying(port, 'proj', 'F1', RESUMES);
    assert.deepEqual([waiting.column, waiting.position], ['upNext', 2], 'last in Up next, behind F3');
    assert.equal((await card(port, 'F1')).control, null);
    assert.deepEqual(pids(rig), seen, 'it waits for a slot');

    finish(rig, 'F2');
    await built(rig, 'F3');
    assert.equal(pids(rig).length, seen.length + 1, 'F3 first; F1 is behind it');
    const third = pids(rig);
    finish(rig, 'F3');
    const again = await eventually(() => rig.stub.runs().find((r) => !third.includes(r.pid) && rig.stub.claimOutput(r.pid) !== ''), 'F1 is built again');
    assert.equal(messageOf(rig, again), '/implement --resume F1');
    assert.equal(rig.stub.claimOutput(again.pid).trim(), 'free');
    assert.deepEqual(snapshot(worktree), before);
  } finally {
    await rig.dispose();
    cleanup(path.dirname(worktree));
  }
});

test('AC4 park on a paused build parks it at once and frees the slot', async () => {
  const project = building(['F1', 'F2']);
  const rig = await startRig({ stub: HOLDING, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    assert.equal(runOf(rig, 'F2'), undefined);
    const answer = await accepted(port, 'F1', 'park');
    assert.deepEqual([answer.status, answer.control, answer.position], [PARKED_AT_CODE, 'parked', null]);
    await newRun(rig, 'F2');
    const parked = await card(port, 'F1');
    assert.deepEqual([parked.column, parked.status, parked.position], ['upNext', PARKED_AT_CODE, null]);
  } finally {
    await rig.dispose();
  }
});

// As the real claude: every child leads a group of its own. All of them ignore SIGTERM, so each has to be killed.
const OWN_GROUPS = { deep: true, detached: true, stubborn: true } as const;

for (const action of ['pause', 'stop', 'park'] as const) {
  test(`AC5 after ${action} the whole process tree is gone, children of children included`, async () => {
    const project = building(['F1']);
    const rig = await startRig({ stub: { ...HOLDING, ...OWN_GROUPS }, projects: { proj: project } });
    try {
      const port = rig.worker.port;
      const [run] = await running(rig, 'F1');
      assert.ok(run);
      const deeper = await eventually(() => (rig.stub.deepPids(run.pid).length === 2 ? rig.stub.deepPids(run.pid) : undefined), 'the two children start');
      const tree = [run.pid, ...deeper];
      assert.deepEqual(tree.map(isAlive), [true, true, true]);
      await accepted(port, 'F1', action);
      if (action !== 'stop') saveStep(project, 'F1', 'green');
      await until(port, 'F1', action === 'park' ? 'parked' : 'paused');
      await gone(...tree);
    } finally {
      await rig.dispose();
    }
  });
}

test('AC5 what a program that ended by itself left behind is ended before the card says it stopped', async () => {
  const project = building(['F1']);
  // Stays 10 s after its children have started, so that the worker has looked at them, then ends with no PR.
  const rig = await startRig({ stub: { script: [{ claim: true }, { pause: 10000 }, DONE], deep: true, detached: true }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    const deeper = await eventually(() => (rig.stub.deepPids(run.pid).length === 2 ? rig.stub.deepPids(run.pid) : undefined), 'the two children start');
    assert.deepEqual(deeper.map(isAlive), [true, true]);
    await cardSaying(port, 'proj', 'F1', STOPPED);
    assert.deepEqual([run.pid, ...deeper].map(isAlive), [false, false, false]);
  } finally {
    await rig.dispose();
  }
});

const CONTROLS: readonly Action[] = ['pause', 'stop', 'park', 'resume'];

test('AC7 never someone else\'s session: every control on a build started in a terminal is refused', async () => {
  const project = building(['F1']);
  // A claim of a minute ago, so nobody may simply take it.
  claimFeature(project, 'a-terminal-session');
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const claim = textOf(project, 'F1', 'claim.md');
    const state = textOf(project, 'F1', 'feature-state.md');
    assert.match(claim, /session: a-terminal-session/);
    assert.equal((await card(port, 'F1')).readOnly, true);
    for (const action of CONTROLS) await refused(port, 'F1', action, 409, /terminal/i);
    assert.equal(textOf(project, 'F1', 'claim.md'), claim);
    assert.equal(textOf(project, 'F1', 'feature-state.md'), state);
    assert.equal((await card(port, 'F1')).control, null);
    assert.deepEqual(rig.stub.runs(), []);
  } finally {
    await rig.dispose();
  }
});

test('AC7 a claim a terminal took from a paused build is not taken back by Resume', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    featureState(project, ['claim', '--feature', 'F1', '--session', 'a-terminal-session', '--take-over']);
    const claim = textOf(project, 'F1', 'claim.md');
    await refused(port, 'F1', 'resume', 409, /terminal|session|claim/i);
    assert.equal(textOf(project, 'F1', 'claim.md'), claim);
    assert.equal(rig.stub.runs().length, 1, 'nothing was started');
  } finally {
    await rig.dispose();
  }
});

// What a restart must not change.
async function held(port: number): Promise<unknown> {
  const cards = await Promise.all(['F1', 'F2'].map((fid) => card(port, fid)));
  return { cards: cards.map((c) => [c.fid, c.column, c.status, c.control, c.position]), slots: (await board(port)).slots };
}

test('AC8 paused survives a restart, and so does parked', async () => {
  const project = building(['F1', 'F2', 'F3']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const port = rig.worker.port;
    await running(rig, 'F1', 'F2');
    for (const fid of ['F1', 'F2']) {
      await accepted(port, fid, 'stop');
      await until(port, fid, 'paused', PAUSED);
    }
    await accepted(port, 'F2', 'park');
    await until(port, 'F2', 'parked', PARKED_AT_CODE);
    assert.equal((await card(port, 'F1')).column, 'running');
    const before = await held(port);

    await rig.worker.stop();
    next = await rig.again();
    assert.notEqual(next.pid, rig.worker.pid);
    assert.deepEqual(await held(next.port), before);
    assert.deepEqual((await board(next.port)).slots, { inUse: 1, total: 5 }, 'paused keeps its slot, parked does not');

    // A later build starts, so Up next has been looked through: neither of the two was started by itself.
    const reply = await request(next.port, 'POST', '/api/features/proj/F3/start');
    assert.equal(reply.status, 202, reply.text);
    await newRun(rig, 'F3');
    assert.equal(rig.stub.runs().length, 3);
    assert.equal((await card(next.port, 'F1')).status, PAUSED);
    assert.equal((await card(next.port, 'F2')).status, PARKED_AT_CODE);

    const seen = pids(rig);
    await accepted(next.port, 'F1', 'resume');
    const again = await newRun(rig, 'F1', seen);
    assert.equal(rig.stub.claimOutput(again.pid).trim(), 'free', 'the new worker knows the claim is its own');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});
