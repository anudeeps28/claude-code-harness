// An approval a planning run made itself does not count: only the worker's /approve, or a person later, approves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gone } from './control-helpers.js';
import { request } from './helpers.js';
import { conflict, errorOf, planScript, post, slotsBecome, stateOf, taken, told } from './gate-helpers.js';
import { built, cardSaying, eventually } from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';

const APPROVE = { state: ['approve', '--feature', '$FID', '--take-recommended'] };
const WORDS = /^Plan gate · approve it again: an approval made during the planning run does not count/;

// A planning run that shows its gate, approves it itself, and then ends its turn or stays in it.
function approving(after: 'turn' | 'open'): readonly unknown[] {
  const script = planScript(after);
  const at = script.findIndex((step) => (step as { gate?: string }).gate === 'show-$FID') + 2;
  return [...script.slice(0, at), APPROVE, ...script.slice(at)];
}

function project(): string {
  const folder = runProject('proj', {});
  writeTask(folder, 'F1');
  return folder;
}

async function planned(rig: Rig, folder: string) {
  await taken(rig.worker.port, 'F1', 'plan');
  const run = await told(rig, '/implement F1');
  rig.stub.signal('show-F1');
  await eventually(() => (/^plan-approved: yes$/m.test(stateOf(folder, 'F1')) ? true : undefined), 'the run approves itself');
  return run;
}

function notApproved(folder: string): void {
  assert.match(stateOf(folder, 'F1'), /^plan-approved: no$/m);
  assert.match(stateOf(folder, 'F1'), /^gate-shown: yes$/m);
  assert.match(stateOf(folder, 'F1'), /^phase: planning$/m);
}

test('a planning run that approves itself is set back at its end, and the person approves', async () => {
  const folder = project();
  const rig = await startRig({ stub: { script: approving('turn') }, projects: { proj: folder } });
  try {
    const { port } = rig.worker;
    const run = await planned(rig, folder);
    await gone(run.pid);
    await slotsBecome(port, 0, 5);
    await cardSaying(port, 'proj', 'F1', WORDS);
    notApproved(folder);
    const start = await post(port, 'F1', 'approve');
    assert.equal(start.status, 202, `the person approves it: ${start.text}`);
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

test('a start asked while that planning run is still on is refused', async () => {
  const folder = project();
  const rig = await startRig({ stub: { script: approving('open') }, projects: { proj: folder } });
  try {
    await planned(rig, folder);
    const reply = await rig.start('proj', 'F1');
    assert.equal(reply.status, 409, reply.text);
    assert.match(errorOf(reply), /already on/);
    await conflict(rig.worker.port, 'F1', 'approve', /already on/);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('it holds after a crash of the worker: the next one sets it back and starts nothing', async () => {
  const folder = project();
  const rig = await startRig({ stub: { script: approving('open') }, projects: { proj: folder } });
  let second: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const run = await planned(rig, folder);
    await rig.worker.crash();
    second = await rig.again();
    const reply = await request(second.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 409, reply.text);
    assert.match(errorOf(reply), /not approved/);
    await gone(run.pid);
    await cardSaying(second.port, 'proj', 'F1', WORDS);
    notApproved(folder);
    assert.equal(rig.stub.runs().length, 1, 'nothing is built on the run’s own approval');
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});
