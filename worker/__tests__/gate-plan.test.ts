// Planning runs in Up next (story 6j2VjG4g28qV4rH2): plans and builds share `slots` (AC6), and Pause, Stop now, Park,
// Resume, the order of the list and a restart work on them as on builds (AC1, AC6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { git } from './helpers.js';
import { accepted, gone, logLine, until } from './control-helpers.js';
import {
  answersOf, nextRuns, PLAN_GATE, planScript, programsOn, replanScript, slotsBecome, slotsOf, stateOf, taken, told, upNext,
  WAITS_FOR_SLOT, WRITING,
} from './gate-helpers.js';
import {
  addOrigin, blockedFeature, blockerFeature, built, cardOf, cardSaying, eventually, finish, finishingScript, lookupStandIn,
  putQueue, queue, queueFile, queueItems, runOf,
} from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { isAlive } from './stub.js';

// A project whose `plans` have a task file and no plan yet, beside the approved Features in `builds`.
function mixed(plans: readonly string[], builds: readonly string[] = []): string {
  const project = runProject('proj', Object.fromEntries(builds.map((fid) => [fid, {}])));
  for (const fid of plans) writeTask(project, fid);
  return project;
}

const BUILD = { script: finishingScript() };
const PLAN = { script: planScript() };

test('AC6 plans and builds share the slots, and a plan waits for a free one', async () => {
  const project = mixed(['F2', 'F3'], ['F1']);
  blockerFeature(project, 'B1', 'Base feature', true);
  blockedFeature(project, 'F4', ['B1']);
  lookupStandIn(project);
  const rig = await startRig({ stub: BUILD, settings: { slots: 2 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const build = await built(rig, 'F1');
    nextRuns(rig.stub, PLAN);
    await taken(port, 'F2', 'plan');
    const first = await told(rig, '/implement F2');
    await queue(rig, 'proj', 'F4');
    await cardSaying(port, 'proj', 'F4', 'Starts after Base feature is merged');
    assert.equal(await taken(port, 'F3', 'plan'), 2, 'the first plan is still on, so this one waits behind F4');

    assert.deepEqual([isAlive(build.pid), isAlive(first.pid), await programsOn(rig)], [true, true, 2]);
    assert.deepEqual(await slotsOf(port), { inUse: 2, total: 2 });
    const waiting = await cardSaying(port, 'proj', 'F3', WAITS_FOR_SLOT);
    assert.equal(waiting.position, 2);
    assert.deepEqual(await upNext(port), [['F4', 'build', 1], ['F3', 'plan', 2]]);

    rig.stub.signal('show-F2');
    await told(rig, '/implement F3');
    await gone(first);
    await eventually(() => (/"F3"/.test(queueFile(rig.home)) ? undefined : true), 'F3 leaves queue.json as it starts', () => queueFile(rig.home));
    await slotsBecome(port, 2, 2);
    assert.equal(await programsOn(rig), 2);
    assert.deepEqual(await upNext(port), [['F4', 'build', 1]], 'the build that waits for a merge still waits');
    assert.equal((await cardOf(port, 'proj', 'F2')).status, PLAN_GATE, 'the plan at its gate holds no slot');
  } finally {
    await rig.dispose();
  }
});

test('AC6 planning needs no commit consent and leaves main as it is', async () => {
  const project = mixed(['F1']);
  const origin = addOrigin(project);
  const before = git(project, ['rev-parse', 'HEAD']);
  assert.notEqual(origin.push('later.txt'), before, 'origin is ahead');
  const rig = await startRig({ stub: PLAN, settings: { allowCommitPush: false }, projects: { proj: project } });
  try {
    await taken(rig.worker.port, 'F1', 'plan');
    const run = await told(rig, '/implement F1');
    assert.equal(run.head, before);
    assert.equal(git(project, ['rev-parse', 'HEAD']), before);
  } finally {
    await rig.dispose();
  }
});

test('AC6 the list keeps the kind of each entry when it is reordered', async () => {
  const project = mixed(['F2'], ['F1', 'F3']);
  const rig = await startRig({ stub: BUILD, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await taken(port, 'F2', 'plan');
    await queue(rig, 'proj', 'F3');
    assert.deepEqual(await upNext(port), [['F2', 'plan', 1], ['F3', 'build', 2]]);
    const reply = await putQueue(port, { items: [{ project: 'proj', fid: 'F3' }, { project: 'proj', fid: 'F2' }] });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(await upNext(port), [['F3', 'build', 1], ['F2', 'plan', 2]]);
    nextRuns(rig.stub, { script: [{ gate: 'never' }] });
    finish(rig, 'F1');
    await built(rig, 'F3');
    assert.equal(rig.stub.runs().length, 2);
    assert.deepEqual((await queueItems(port)).map((i) => i.fid), ['F2']);
  } finally {
    await rig.dispose();
  }
});

// One planning run of F1 that is on, its state and questions written and its gate not shown.
async function planning(rig: Rig, project: string) {
  await taken(rig.worker.port, 'F1', 'plan');
  const run = await told(rig, '/implement F1');
  await cardSaying(rig.worker.port, 'proj', 'F1', WRITING);
  await eventually(() => ('q2' in answersOf(project, 'F1') ? true : undefined), 'the plan of F1 is written');
  assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m);
  return run;
}

async function gateReached(rig: Rig, pid: number): Promise<void> {
  rig.stub.signal('show-F1');
  await gone(pid);
  await slotsBecome(rig.worker.port, 0, 5);
  await cardSaying(rig.worker.port, 'proj', 'F1', PLAN_GATE);
}

test('AC1 a planning run that is paused or stopped keeps its slot, and Resume carries it on', async () => {
  const project = mixed(['F1']);
  const rig = await startRig({ stub: PLAN, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const first = await planning(rig, project);
    const pausing = await accepted(port, 'F1', 'pause');
    assert.equal(pausing.control, 'pausing');
    assert.ok(isAlive(first.pid), 'the step is still being finished');
    logLine(project, 'F1', 'phase');
    // Its questions are written, so the card may say both "Question" and "Paused".
    assert.match((await until(port, 'F1', 'paused')).status, /Paused/);
    await gone(first.pid);
    await slotsBecome(port, 1, 5);

    nextRuns(rig.stub, { script: replanScript() });
    await accepted(port, 'F1', 'resume');
    const second = await told(rig, '/implement --resume F1');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused');
    await gone(second.pid);
    await slotsBecome(port, 1, 5);

    await accepted(port, 'F1', 'resume');
    const third = await told(rig, '/implement --resume F1', [second.pid]);
    await gateReached(rig, third.pid);
    assert.equal(rig.stub.runs().length, 3);
  } finally {
    await rig.dispose();
  }
});

test('AC6 a parked planning run frees its slot and goes back in the list as a plan', async () => {
  const project = mixed(['F1'], ['F2']);
  const rig = await startRig({ stub: PLAN, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const first = await planning(rig, project);
    nextRuns(rig.stub, BUILD);
    await queue(rig, 'proj', 'F2');
    await accepted(port, 'F1', 'park');
    logLine(project, 'F1', 'phase');
    await until(port, 'F1', 'parked');
    await gone(first.pid);
    await built(rig, 'F2');
    assert.deepEqual(await upNext(port), [['F1', 'plan', null]]);

    await accepted(port, 'F1', 'resume');
    assert.deepEqual(await upNext(port), [['F1', 'plan', 1]]);
    assert.match((await cardOf(port, 'proj', 'F1')).status, /^(Plan waits for a free slot|Resumes at the next free slot)$/);

    nextRuns(rig.stub, { script: replanScript() });
    finish(rig, 'F2');
    const second = await told(rig, '/implement --resume F1');
    rig.stub.signal('show-F1');
    await gone(second.pid);
    await slotsBecome(port, 0, 1);
    await cardSaying(port, 'proj', 'F1', PLAN_GATE);
  } finally {
    await rig.dispose();
  }
});

test('AC6 a plan that waits is still waiting after a restart, and starts when a slot frees', async () => {
  const project = mixed(['F1'], ['F2']);
  const rig = await startRig({ stub: { script: [{ claim: true }], hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  let second: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await queue(rig, 'proj', 'F2');
    const build = await built(rig, 'F2');
    await eventually(() => (rig.stub.claimOutput(build.pid) !== '' ? true : undefined), 'F2 is claimed');
    await taken(rig.worker.port, 'F1', 'plan');
    await rig.worker.stop();
    nextRuns(rig.stub, PLAN);
    second = await rig.again();
    const { port } = second;
    assert.deepEqual(await upNext(port), [['F1', 'plan', 1]]);
    await cardSaying(port, 'proj', 'F1', WAITS_FOR_SLOT);
    assert.equal(runOf(rig, 'F2')?.pid, build.pid);
    assert.equal(rig.stub.runs().length, 1, 'the paused build keeps the slot');
    await until(port, 'F2', 'paused');

    await accepted(port, 'F2', 'park');
    await told(rig, '/implement F1');
    assert.deepEqual(await upNext(port), [['F2', 'build', null]]);
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});
