// The cases around the four controls (story 6j2Vj97wM9MgP5PR): what counts as the step-finished line, a pause outside a
// story step, a waiting run, a second press, a git lock left behind, the hang count and a build that ends by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, git, request } from './helpers.js';
import { startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { board, cardSaying, eventually, finish, finishingScript, NO_PR, queue, runOf, STOPPED } from './queue-helpers.js';
import {
  accepted, building, card, COMMITTED, control, dirtyWorktree, featureState, gone, HOLDING, logLine, messageOf, newRun,
  PARKED_AT_CODE, PAUSED, PAUSING_AT_CODE, pids, refused, running, saveStep, textOf, until, writeText,
} from './control-helpers.js';
import { DONE } from './step-helpers.js';
import { isAlive } from './stub.js';

const LINES = ['step', 'phase', 'review-done', 'story-committed'] as const;

test('AC1 each step-finished line pauses; a line written before the Pause, or of another kind, does not', async () => {
  const fids = ['F1', 'F2', 'F3', 'F4'];
  const project = building([...fids, 'F5']);
  for (const fid of [...fids, 'F5']) for (const event of LINES) logLine(project, fid, event, 'earlier');
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const runs = await running(rig, 'F5', ...fids);
    const other = runs[0];
    assert.ok(other);
    await accepted(port, 'F5', 'pause');
    for (const fid of fids) await accepted(port, fid, 'pause');
    for (const event of ['run-resumed', 'tracker-error', 'interface-written']) logLine(project, 'F5', event);
    for (const [index, event] of LINES.entries()) {
      const fid = fids[index] as string;
      const run = runs[index + 1];
      assert.ok(run && isAlive(run.pid), `${fid} still finishes its step`);
      assert.equal((await card(port, fid)).control, 'pausing');
      logLine(project, fid, event);
      assert.equal((await until(port, fid, 'paused', PAUSED)).column, 'running');
      assert.equal(isAlive(run.pid), false, `${event}: the build is gone`);
    }
    assert.ok(isAlive(other.pid), 'no other line counts');
    assert.equal((await card(port, 'F5')).control, 'pausing');
  } finally {
    await rig.dispose();
  }
});

test('AC1 a changed step= in feature-state.md counts with no line in progress.log', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    await accepted(port, 'F1', 'pause');
    writeText(project, 'F1', 'feature-state.md', textOf(project, 'F1', 'feature-state.md').replace('step=code', 'step=green'));
    await until(port, 'F1', 'paused', PAUSED);
    assert.equal(isAlive(run.pid), false);
    assert.equal(textOf(project, 'F1', 'progress.log'), '');
  } finally {
    await rig.dispose();
  }
});

test('AC1 outside a story step Pause names the phase and waits for its line', async () => {
  const project = building(['F1'], COMMITTED);
  featureState(project, ['set', '--feature', 'F1', 'phase=reviewing']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    const answer = await accepted(port, 'F1', 'pause');
    assert.match(answer.status, /^Pausing · finishing .*review.* first$/i);
    assert.equal(answer.control, 'pausing');
    assert.ok(isAlive(run.pid));
    logLine(project, 'F1', 'review-done');
    await until(port, 'F1', 'paused', PAUSED);
    assert.equal(isAlive(run.pid), false);
  } finally {
    await rig.dispose();
  }
});

test('AC1 Pause on a run that is already waiting for an answer ends it at once', async () => {
  const project = building(['F1']);
  const question = JSON.stringify([{ id: 'pause-1', text: 'Which?', answer: null }]);
  const script = [{ claim: true }, { write: 'tasks/features/F1/questions.json', text: question }, DONE];
  const rig = await startRig({ stub: { script, hold: true, stayAlive: true }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    await eventually(() => (rig.stub.inputClosed(run.pid) ? true : undefined), 'the turn has ended');
    assert.ok(isAlive(run.pid));
    await accepted(port, 'F1', 'pause');
    // No step is saved and no line is written.
    const paused = await until(port, 'F1', 'paused', 'Question · Paused');
    assert.equal(paused.column, 'needsYou', 'the question still asks for the person');
    await gone(run.pid);
  } finally {
    await rig.dispose();
  }
});

test('AC2 Stop now while still pausing ends the build at once', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    assert.equal((await accepted(port, 'F1', 'pause')).status, PAUSING_AT_CODE);
    assert.ok(isAlive(run.pid));
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    await gone(run.pid);
    assert.match(textOf(project, 'F1', 'feature-state.md'), /step=code/);
    // The step saved by hand afterwards starts nothing and changes nothing.
    saveStep(project, 'F1', 'green');
    // Written after the step: once the card shows it, the worker has seen what came before.
    writeText(project, 'F1', 'questions.json', '[{"id":"q1","text":"Which?","answer":null}]');
    await until(port, 'F1', 'paused', 'Question · Paused');
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('AC2 a git lock left behind is named on the card and never deleted', async () => {
  const project = building(['F1']);
  const worktree = dirtyWorktree(project, 'F1');
  const lock = path.resolve(worktree, git(worktree, ['rev-parse', '--git-path', 'index.lock']));
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    // As a git command that was cut off leaves it.
    fs.writeFileSync(lock, 'left\n');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused');
    const paused = await cardSaying(port, 'proj', 'F1', /index\.lock/);
    assert.match(paused.status, /^Paused/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'left\n');
    const seen = pids(rig);
    await accepted(port, 'F1', 'resume');
    await newRun(rig, 'F1', seen);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'left\n');
  } finally {
    await rig.dispose();
    cleanup(path.dirname(worktree));
  }
});

test('AC3 a deliberate pause is no hang: resume clears the count, so /implement does not ask whether it is stuck', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    featureState(project, ['set', '--feature', 'F1', '--story', 'S1', 'hangs=1']);
    assert.match(textOf(project, 'F1', 'feature-state.md'), /hangs=1/);
    const seen = pids(rig);
    await accepted(port, 'F1', 'resume');
    await newRun(rig, 'F1', seen);
    const said = featureState(project, ['hung', '--feature', 'F1', '--now', '2027-01-01T00:00:00Z']);
    assert.match(said, /^relaunch S1:/m);
    assert.doesNotMatch(said, /^ask /m);
  } finally {
    await rig.dispose();
  }
});

test('AC3 a control that does not fit the state is refused with the reason', async () => {
  const project = building(['F1', 'F2']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    await refused(port, 'F1', 'resume', 409);
    // F2 is approved and was never started.
    for (const action of ['pause', 'stop', 'resume'] as const) await refused(port, 'F2', action, 409);
    await refused(port, 'F99', 'pause', 404, /F99/);
    const elsewhere = await control(port, 'F1', 'pause', 'nope');
    assert.equal(elsewhere.status, 404, elsewhere.text);
    const read = await request(port, 'GET', '/api/features/proj/F1/pause');
    assert.equal(read.status, 405, read.text);
    const stranger = await request(port, 'POST', '/api/features/proj/F1/stop', { token: null });
    assert.equal(stranger.status, 401, stranger.text);
    assert.ok(isAlive(run.pid), 'nothing refused has touched the build');
    assert.equal(rig.stub.runs().length, 1);

    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    await refused(port, 'F1', 'pause', 409);
    await refused(port, 'F1', 'stop', 409);
    assert.equal((await card(port, 'F1')).status, PAUSED);
  } finally {
    await rig.dispose();
  }
});

// What a paused build may leave that still asks for the person: the card's words and how the files come to say it.
const ASKS: readonly (readonly [string, string, (project: string) => void])[] = [
  ['F1', 'Question · Paused', (p) => writeText(p, 'F1', 'questions.json', '[{"id":"q1","text":"Which?","answer":null}]')],
  ['F2', 'Stuck · Paused', (p) => featureState(p, ['set', '--feature', 'F2', '--story', 'S1', 'status=stuck'])],
  ['F3', 'Plan gate · Paused', (p) => writeText(p, 'F3', 'feature-state.md', textOf(p, 'F3', 'feature-state.md').replace('plan-approved: yes', 'plan-approved: no'))],
];

test('AC1 a paused build with an open question, a stuck story or a plan gate stays in Needs you and says both', async () => {
  const project = building(ASKS.map(([fid]) => fid));
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, ...ASKS.map(([fid]) => fid));
    for (const [fid, status, leave] of ASKS) {
      await accepted(port, fid, 'stop');
      await until(port, fid, 'paused', PAUSED);
      leave(project);
      const asking = await until(port, fid, 'paused', status);
      assert.equal(asking.column, 'needsYou', fid);
    }
  } finally {
    await rig.dispose();
  }
});

// The first program's turn ends when the test says so, with no PR and no finish; every later one stays.
const endingOnce = { script: [{ claim: true }, ...finishingScript(null)] };
const holdFromNow = (rig: Rig) => fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify(HOLDING));

test('AC1 a build that ends by itself with no PR and no finish after Pause was pressed is Paused', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: endingOnce, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    assert.equal((await accepted(port, 'F1', 'pause')).control, 'pausing');
    holdFromNow(rig);
    finish(rig, 'F1');
    await gone(run.pid);
    const paused = await until(port, 'F1', 'paused', PAUSED);
    assert.equal(paused.column, 'running');
    assert.deepEqual((await board(port)).slots, { inUse: 1, total: 5 });
    await accepted(port, 'F1', 'resume');
    await newRun(rig, 'F1', [run.pid]);
  } finally {
    await rig.dispose();
  }
});

// Slots 1: F1 has ended by itself before its PR or its finish and holds the slot; F2 waits for it.
async function stoppedRig(): Promise<{ readonly rig: Rig; readonly first: number }> {
  const rig = await startRig({ stub: endingOnce, settings: { slots: 1 }, projects: { proj: building(['F1', 'F2']) } });
  try {
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    await queue(rig, 'proj', 'F2');
    holdFromNow(rig);
    finish(rig, 'F1');
    await gone(run.pid);
    const stopped = await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);
    assert.equal(stopped.column, 'needsYou');
    return { rig, first: run.pid };
  } catch (error) {
    await rig.dispose();
    throw error;
  }
}

test('AC3 Resume on a build that stopped by itself starts it again in its own slot', async () => {
  const { rig, first } = await stoppedRig();
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    // A restart does not make a build that stopped by itself a paused one.
    await rig.worker.stop();
    next = await rig.again();
    const port = next.port;
    const stopped = await cardSaying(port, 'proj', 'F1', STOPPED);
    assert.equal((await card(port, 'F1')).control, null, stopped.status);
    assert.equal((await accepted(port, 'F1', 'resume')).control, null);
    const again = await newRun(rig, 'F1', [first]);
    assert.equal(messageOf(rig, again), '/implement --resume F1');
    assert.equal(rig.stub.claimOutput(again.pid).trim(), 'free');
    assert.equal(runOf(rig, 'F2'), undefined, 'it kept its slot');
    assert.equal((await card(port, 'F2')).position, 1);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC4 Park on a build that stopped by itself frees the slot at once', async () => {
  const { rig } = await stoppedRig();
  try {
    const port = rig.worker.port;
    assert.equal((await card(port, 'F1')).control, null);
    const answer = await accepted(port, 'F1', 'park');
    assert.deepEqual([answer.status, answer.control, answer.position], [PARKED_AT_CODE, 'parked', null]);
    await newRun(rig, 'F2');
    const parked = await card(port, 'F1');
    assert.deepEqual([parked.column, parked.status, parked.position], ['upNext', PARKED_AT_CODE, null]);
    assert.deepEqual((await board(port)).slots, { inUse: 1, total: 1 });
  } finally {
    await rig.dispose();
  }
});

const ENDS = [
  ['pr-opened', 'inPr', 'PR #1'],
  ['run-finished', 'needsYou', NO_PR],
] as const;

for (const [event, column, status] of ENDS) {
  test(`AC1 a build that ends by itself with ${event} while pausing is not shown as paused`, async () => {
    const project = building(['F1']);
    const rig = await startRig({ stub: { script: [{ claim: true }, ...finishingScript(event)] }, projects: { proj: project } });
    try {
      const port = rig.worker.port;
      const [run] = await running(rig, 'F1');
      assert.ok(run);
      assert.equal((await accepted(port, 'F1', 'pause')).control, 'pausing');
      finish(rig, 'F1');
      await gone(run.pid);
      const after = await cardSaying(port, 'proj', 'F1', status);
      assert.equal(after.column, column);
      // The card follows the log; the slot is freed a moment later, once the last processes of the run are seen gone.
      const freed = await eventually(async () => {
        const slots = (await board(port)).slots as { readonly inUse: number };
        return slots.inUse === 0 ? slots : undefined;
      }, 'the slot is freed');
      assert.deepEqual(freed, { inUse: 0, total: 5 });
      assert.equal((await card(port, 'F1')).control, null);
      await refused(port, 'F1', 'resume', 409);
      assert.equal(rig.stub.runs().length, 1);
    } finally {
      await rig.dispose();
    }
  });
}
