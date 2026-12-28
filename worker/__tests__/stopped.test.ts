// A run that ended before its PR or its finish keeps its slot, and its card says so (story 6j2VRh5Jr3ChMJM2: AC2; story
// 6jG5GQRCQP6Hc7H2: AC13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claimFeature, features, runProject, startRig, writeFeature } from './run-helpers.js';
import { answer, asking, waiter } from './finished-helpers.js';
import { branchOf, feature, mergeCommit, save } from './proof-helpers.js';
import type { Rig } from './run-helpers.js';
import { request } from './helpers.js';
import { accepted, gone, HOLDING, messageOf, newRun, PAUSED, pids, running, until } from './control-helpers.js';
import { board, built, cardOf, cardSaying, eventually, finish, finishingScript, queue, READY, runOf, STOPPED } from './queue-helpers.js';
import { featureState, PENDING_S1 } from './sse.js';

test('AC2 a run that ended with no PR and wrote nothing is in Needs you and says it holds a slot', async () => {
  const project = runProject('proj', features('F1'));
  const rig = await startRig({ stub: { script: finishingScript(null) }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    assert.notEqual((await cardOf(rig.worker.port, 'proj', 'F1')).status, STOPPED, 'not while the run is on');
    finish(rig, 'F1');
    await gone(first.pid);
    const card = await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);
    assert.equal(card.column, 'needsYou');
    assert.equal((card as { control?: unknown }).control, null, 'it ended by itself: it is not paused');
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 5 });

    // A terminal session takes it over: it is no longer the worker's.
    claimFeature(project, 'a-terminal-session');
    assert.notEqual((await cardOf(rig.worker.port, 'proj', 'F1')).status, STOPPED);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 0, total: 5 });
  } finally {
    await rig.dispose();
  }
});

test('AC10 an ended run of a merged Feature gives its slot back', async () => {
  const project = runProject('proj', {});
  const five = ['S1', 'S2', 'S3', 'S4', 'S5'];
  // F1 has its five stories, F2 too: only their saves on main differ.
  const shas: Record<string, string[]> = {};
  for (const fid of ['F1', 'F2']) {
    const stories = five.map((sid) => `${sid}-${fid}`);
    writeFeature(project, fid);
    shas[fid] = stories.map((sid) => save(project, branchOf(fid), sid));
    feature(project, fid, { stories });
  }
  const rig = await startRig({ stub: { script: finishingScript(null) }, projects: { proj: project } });
  try {
    for (const fid of ['F1', 'F2']) {
      await queue(rig, 'proj', fid);
      const record = await built(rig, fid);
      finish(rig, fid);
      await gone(record.pid);
      await cardSaying(rig.worker.port, 'proj', fid, STOPPED);
    }
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 2, total: 5 });

    // All of F1 comes in; three of the five stories of F2.
    mergeCommit(project, shas['F1']![4]!);
    mergeCommit(project, shas['F2']![2]!);
    await cardSaying(rig.worker.port, 'proj', 'F1', /^Merged/);
    assert.equal((await cardOf(rig.worker.port, 'proj', 'F1')).column, 'merged');
    const part = await cardOf(rig.worker.port, 'proj', 'F2');
    assert.deepEqual([part.column, part.status], ['needsYou', STOPPED], '3 of 5 and no PR open: as before');
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 5 });
  } finally {
    await rig.dispose();
  }
});

// A stop of the worker ends its runs; after a crash the next start ends the leftover. Either way the run is Paused.
for (const how of ['stop', 'crash'] as const) {
  test(`AC8 a run that a worker ${how} ended is Paused, keeps its slot and only Resume carries it on`, async () => {
    const rig = await startRig({ stub: HOLDING, projects: { proj: runProject('proj', features('F1', 'F2')) } });
    let next: Awaited<ReturnType<Rig['again']>> | undefined;
    try {
      const [first] = await running(rig, 'F1');
      assert.ok(first);
      await (how === 'stop' ? rig.worker.stop() : rig.worker.crash());
      next = await rig.again();
      const port = next.port;
      const paused = await until(port, 'F1', 'paused', PAUSED);
      assert.equal(paused.column, 'running');
      await gone(first.pid);
      assert.deepEqual((await board(port)).slots, { inUse: 1, total: 5 });

      // A later build starts, so Up next has been looked through: the paused one was not started by itself.
      const later = await request(port, 'POST', '/api/features/proj/F2/start');
      assert.equal(later.status, 202, later.text);
      await newRun(rig, 'F2');
      assert.equal(rig.stub.runs().length, 2);
      const start = await request(port, 'POST', '/api/features/proj/F1/start');
      assert.equal(start.status, 409, `only Resume carries it on: ${start.text}`);

      const seen = pids(rig);
      await accepted(port, 'F1', 'resume');
      const again = await newRun(rig, 'F1', seen);
      assert.equal(messageOf(rig, again), '/implement --resume F1');
      assert.equal(rig.stub.claimOutput(again.pid).trim(), 'free');
    } finally {
      await next?.stop();
      await rig.dispose();
    }
  });
}

const featureFile = (project: string, fid: string, name: string) => path.join(project, 'tasks', 'features', fid, name);

const writeState = (project: string, fid: string, story: string, header: (text: string) => string = (text) => text) =>
  fs.writeFileSync(featureFile(project, fid, 'feature-state.md'), header(featureState([story]).replace(/F1/g, fid)));

const appendEvents = (project: string, fid: string, ...events: readonly string[]) => {
  const line = (event: string) => `[harness] ts=2026-12-10T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #1"\n`;
  fs.appendFileSync(featureFile(project, fid, 'progress.log'), events.map(line).join(''));
};

// What each ended run left behind, and the card that must show it: column and status.
const LEFT: readonly (readonly [string, string, string, (project: string) => void])[] = [
  ['F1', 'needsYou', 'Question · holds a slot', (p) => fs.writeFileSync(featureFile(p, 'F1', 'questions.json'), '[{"id":"q1","text":"Which?","answer":null}]')],
  ['F2', 'needsYou', 'Stuck · holds a slot', (p) => writeState(p, 'F2', 'story S1: status=stuck title=First story blockers= attempts=3')],
  ['F3', 'needsYou', 'Plan gate · holds a slot', (p) => writeState(p, 'F3', PENDING_S1, (t) => t.replace('plan-approved: yes', 'gate-shown: yes\nplan-approved: no'))],
  // A PR once opened frees the slot, also when the run was carried on after it.
  ['F4', 'inPr', 'PR #1', (p) => appendEvents(p, 'F4', 'pr-opened', 'run-resumed')],
];

test('AC2 an ended run that left a question, a stuck story, a plan gate or a PR says that, and that it holds a slot', async () => {
  const project = runProject('proj', features(...LEFT.map(([fid]) => fid)));
  const rig = await startRig({ stub: { script: finishingScript(null) }, projects: { proj: project } });
  try {
    for (const [fid, , , leave] of LEFT) {
      await queue(rig, 'proj', fid);
      const record = await built(rig, fid);
      finish(rig, fid);
      await gone(record.pid);
      await cardSaying(rig.worker.port, 'proj', fid, STOPPED);
      leave(project);
    }
    for (const [fid, column, status] of LEFT) {
      const card = await cardOf(rig.worker.port, 'proj', fid);
      assert.deepEqual([card.column, card.status], [column, status], fid);
    }
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 3, total: 5 });

    // A terminal session takes F1 over: it holds no slot, and its card no longer says so.
    claimFeature(project, 'a-terminal-session');
    assert.equal((await cardOf(rig.worker.port, 'proj', 'F1')).status, 'Question');
  } finally {
    await rig.dispose();
  }
});

// The session id a program was started with.
const sessionOf = (argv: readonly string[]): string => argv[argv.indexOf(argv.includes('--resume') ? '--resume' : '--session-id') + 1] as string;

test('AC2 a second session that ends before it claims keeps the slot, although the claim names the first', async () => {
  const project = runProject('proj', features('F1', 'F2', 'F3', 'F4'));
  const rig = await startRig({ stub: { script: finishingScript(null) }, settings: { slots: 2 }, projects: { proj: project } });
  const script = (value: readonly unknown[]) => fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify({ script: value }));
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    // The first session's claim, long idle, so that the next start is a new session.
    claimFeature(project, sessionOf(first.argv), '2026-12-01T00:00:00Z');
    finish(rig, 'F1');
    await gone(first.pid);
    await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);

    await queue(rig, 'proj', 'F1');
    const second = await eventually(() => rig.stub.runs([first.pid])[0], 'F1 is started again');
    assert.notEqual(sessionOf(second.argv), sessionOf(first.argv), 'it is a new session');
    await gone(second.pid);
    await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);

    script(finishingScript());
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await queue(rig, 'proj', 'F3');
    await queue(rig, 'proj', 'F4');
    finish(rig, 'F2');
    await built(rig, 'F3');
    await cardSaying(rig.worker.port, 'proj', 'F4', READY);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 2, total: 2 });
    assert.equal(runOf(rig, 'F4'), undefined);
  } finally {
    await rig.dispose();
  }
});

// B1's build is on, with its one story saved; F2 waits for it. `check` runs after the build has ended and B1 is merged.
async function mergedAfterItsRun(check: (port: number) => Promise<void>): Promise<void> {
  const project = runProject('proj', {});
  writeFeature(project, 'B1');
  const sha = save(project, branchOf('B1'), 'b-1');
  feature(project, 'B1', { stories: ['b-1'] });
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const rig = await startRig({ stub: { script: finishingScript(null) }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'B1');
    const record = await built(rig, 'B1');
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 5 }, 'it holds one while its run is on');
    mergeCommit(project, sha);
    finish(rig, 'B1');
    await gone(record.pid);
    await cardSaying(rig.worker.port, 'proj', 'B1', /^Merged/);
    await check(rig.worker.port);
  } finally {
    await rig.dispose();
  }
}

const slotsBecomeFree = (port: number): Promise<true> =>
  eventually(async () => ((await board(port)).slots as { inUse: number }).inUse === 0 || undefined, 'no slot is in use');

test('AC13 a question about a merged Feature holds no slot', async () => {
  await mergedAfterItsRun(async (port) => {
    await slotsBecomeFree(port);
  });
});

test('AC13 neither answer to the question takes a slot', async () => {
  await mergedAfterItsRun(async (port) => {
    await asking(port, 'B1');
    await slotsBecomeFree(port);
    await answer(port, 'B1', 'more');
    assert.deepEqual((await board(port)).slots, { inUse: 0, total: 5 }, 'after the No');
    await answer(port, 'B1', 'finished');
    assert.deepEqual((await board(port)).slots, { inUse: 0, total: 5 }, 'after the Yes');
  });
});
