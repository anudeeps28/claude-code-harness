// What the review of Pause, Stop now, Park and Resume found (story 6j2Vj97wM9MgP5PR, round 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, tempHome } from './helpers.js';
import { requireHook } from './hooks.js';
import { startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { cardSaying, eventually, finish, finishingScript, queue, queueItems, runOf, STOPPED } from './queue-helpers.js';
import {
  accepted, AT_CODE, building, card, control, featureState, gone, HOLDING, messageOf, newRun, PARKED_AT_CODE, PAUSED,
  pids, refused, RESUMES, running, saveStep, textOf, until, writeText,
} from './control-helpers.js';
import { readRuns } from '../lib/runs-file.js';
import { isAlive } from './stub.js';

const AT_COMMIT = [
  AT_CODE.replace('step=code', 'step=commit'),
  'story S2: status=pending title=Second story blockers=S1 attempts=0',
].join('\n');

const progress = (project: string, sid: string, event: string): void => {
  const script = path.join(project, '.claude', 'skills', 'implement', 'bin', 'progress.js');
  execFileSync(process.execPath, [script, '--root', project, '--feature', 'F1', sid, event, 'coding', 'x']);
};

test('C1 a Pause during "commit the story": the resume logs story-committed, and the sequence is right', async () => {
  const project = building(['F1'], AT_COMMIT);
  progress(project, 'S1', 'story-started');
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await accepted(port, 'F1', 'pause');
    featureState(project, ['set', '--feature', 'F1', '--story', 'S1', 'status=committed', 'commit=abc1234', 'finished=2026-12-23T10:00:00Z', 'step=done']);
    await until(port, 'F1', 'paused', PAUSED);
    assert.doesNotMatch(textOf(project, 'F1', 'progress.log'), /event=story-committed/, 'the run was ended before it logged it');

    assert.match(featureState(project, ['resume', '--feature', 'F1']), /^logged S1: /m);
    assert.match(textOf(project, 'F1', 'progress.log'), /^\[harness\] ts=2026-12-23T10:00:00Z feature=F1 story=S1 event=story-committed /m);
    progress(project, 'S2', 'story-started');
    assert.equal(featureState(project, ['sequence', '--feature', 'F1']).trim(), 'ok');
  } finally {
    await rig.dispose();
  }
});

test('C2 a step saved by the run itself has its line, however fast the worker ends the run', async () => {
  const project = building(['F1']);
  const script = [{ claim: true }, { gate: 'save' }, { state: ['set', '--feature', '$FID', '--story', 'S1', 'step=green'] }];
  const rig = await startRig({ stub: { script, hold: true, stayAlive: true }, projects: { proj: project }, env: { NODE_OPTIONS: requireHook('slow-progress.cjs') } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await accepted(port, 'F1', 'pause');
    rig.stub.signal('save');
    await until(port, 'F1', 'paused', PAUSED);
    assert.match(textOf(project, 'F1', 'progress.log'), / story=S1 event=step /);
  } finally {
    await rig.dispose();
  }
});

test('C3 Park on a pausing build does not miss a step that was already saved', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [run] = await running(rig, 'F1');
    assert.ok(run);
    await accepted(port, 'F1', 'pause');
    // Saved, with no line: the worker waits a moment for one, and Park is pressed meanwhile.
    writeText(project, 'F1', 'feature-state.md', textOf(project, 'F1', 'feature-state.md').replace('step=code', 'step=green'));
    await accepted(port, 'F1', 'park');
    await until(port, 'F1', 'parked');
    await gone(run.pid);
  } finally {
    await rig.dispose();
  }
});

// A parked build, with a claim that a terminal session took at `when`.
async function parkedAndClaimed(rig: Rig, project: string, when: string | undefined): Promise<void> {
  const port = rig.worker.port;
  await running(rig, 'F1');
  await accepted(port, 'F1', 'stop');
  await until(port, 'F1', 'paused', PAUSED);
  await accepted(port, 'F1', 'park');
  await until(port, 'F1', 'parked', PARKED_AT_CODE);
  const now = when === undefined ? [] : ['--now', when];
  featureState(project, ['claim', '--feature', 'F1', '--session', 'a-terminal-session', '--take-over', ...now]);
}

test('C5 a parked build that a terminal worked on long ago can be resumed', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    await parkedAndClaimed(rig, project, '2020-01-01T00:00:00Z');
    const before = pids(rig);
    await accepted(rig.worker.port, 'F1', 'resume');
    const again = await newRun(rig, 'F1', before);
    assert.equal(rig.stub.claimOutput(again.pid).trim().split('\n').at(-1), 'free');
  } finally {
    await rig.dispose();
  }
});

test('C5 a parked build that a terminal is working on now is still refused', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    await parkedAndClaimed(rig, project, undefined);
    await refused(rig.worker.port, 'F1', 'resume', 409, /terminal/i);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('C6 a stopped build whose parked entry was written before a crash is repaired and frees its slot', async () => {
  const project = building(['F1', 'F2']);
  const stub = { script: [{ claim: true }, ...finishingScript(null)] };
  const rig = await startRig({ stub, settings: { slots: 1 }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const [first] = await running(rig, 'F1');
    assert.ok(first);
    await queue(rig, 'proj', 'F2');
    fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify(HOLDING));
    finish(rig, 'F1');
    await gone(first.pid);
    await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);
    await rig.worker.stop();
    // As Park leaves it when the worker dies between its two writes.
    const file = path.join(rig.home, 'queue.json');
    const items = (JSON.parse(fs.readFileSync(file, 'utf8')) as { items: unknown[] }).items;
    fs.writeFileSync(file, JSON.stringify({ items: [...items, { project: 'proj', fid: 'F1', id: 'x', parked: true }] }));

    next = await rig.again();
    await newRun(rig, 'F2');
    assert.equal(readRuns(rig.home).find((r) => r.fid === 'F1')?.control, 'parked');
    assert.equal((await card(next.port, 'F1')).status, PARKED_AT_CODE);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('Q1 Park works again on a resumed parked build that still waits for a slot', async () => {
  const project = building(['F1', 'F2']);
  const rig = await startRig({ stub: HOLDING, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await running(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused', PAUSED);
    await accepted(port, 'F1', 'park');
    await newRun(rig, 'F2');
    await accepted(port, 'F1', 'resume');
    await cardSaying(port, 'proj', 'F1', RESUMES);
    await refused(port, 'F1', 'resume', 409, /waiting/i);

    const answer = await accepted(port, 'F1', 'park');
    assert.deepEqual([answer.status, answer.control, answer.position], [PARKED_AT_CODE, 'parked', null]);
    assert.equal((await queueItems(port)).find((i) => i.fid === 'F1')?.position, null);
    assert.equal(rig.stub.runs().length, 2);
  } finally {
    await rig.dispose();
  }
});

test('Q2 a card that cannot be read after a control is not a 500: the control was done', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project }, env: { NODE_OPTIONS: requireHook('unread-card.cjs') } });
  try {
    await queue(rig, 'proj', 'F1');
    const run = await eventually(() => runOf(rig, 'F1'), 'the build is started');
    await eventually(() => (rig.stub.claimOutput(run.pid) === '' ? undefined : true), 'it claims the Feature');
    const reply = await control(rig.worker.port, 'F1', 'stop');
    assert.equal(reply.status, 202, reply.text);
    assert.deepEqual(reply.json, { project: 'proj', fid: 'F1' });
    await gone(run.pid);
    assert.equal(isAlive(run.pid), false);
    assert.equal(messageOf(rig, run), '/implement --resume F1');
  } finally {
    await rig.dispose();
  }
});

test('Q3 a saved run with an unknown control or ownClaim is not read', () => {
  const home = tempHome();
  const entry = { project: 'proj', fid: 'F1', run: '11111111-2222-4333-8444-555555555555', pid: 999, state: 'ended' };
  const runs = [
    { ...entry, fid: 'good', control: 'paused', ownClaim: true },
    { ...entry, fid: 'odd-control', control: 'resting' },
    { ...entry, fid: 'odd-claim', ownClaim: 'yes' },
  ];
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs }));
    assert.deepEqual(readRuns(home).map((r) => r.fid), ['good']);
  } finally {
    cleanup(path.dirname(home));
  }
});

test('Q5 the card says nothing of a step for a story whose step is done', () => {
  const project = building(['F1'], AT_CODE.replace('step=code', 'step=done'));
  saveStep(project, 'F1', 'tests');
  assert.doesNotMatch(textOf(project, 'F1', 'progress.log'), /step done finished/);
});
