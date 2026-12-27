// When a Feature's blockers let it start (story 6j2VRh5Jr3ChMJM2: AC3, AC8; story 6jG5GQRCQP6Hc7H2: AC10). get-merged-pr.sh and get-blockers.sh are
// stand-ins in the project's .claude/; a Feature queued behind the blocked one shows that the scheduler has run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { request, runBash } from './helpers.js';
import type { Worker } from './helpers.js';
import { runProject, startRig, taskFile, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import {
  blockedFeature, blockerFeature, blockersStandIn, built, cardSaying, lookupStandIn, queue, queueItems, runOf, squashOnMain, wake,
} from './queue-helpers.js';
import { branchOf, branchPrs, feature, mergeCommit, pr, prOpened, save, shownCard, squash, worktree } from './proof-helpers.js';
import { waitFor } from './sse.js';
import { closeTask, heartbeat, mergedFeature, sayYes, waiter } from './finished-helpers.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';

const sentinels = (...fids: string[]) => Object.fromEntries(fids.map((fid) => [fid, {}]));
const WAITS = 'Starts after Base feature is merged';

test('AC3 waits for the merge, starts after it, never on a failed lookup', async () => {
  const project = runProject('proj', sentinels('S1', 'S2', 'S3'));
  blockerFeature(project, 'B1', 'Base feature', true);
  // Its ticket is closed: with a PR to look at, that lets nothing through.
  fs.writeFileSync(taskFile(project, 'B1'), fs.readFileSync(taskFile(project, 'B1'), 'utf8').replace('state: open', 'state: closed'));
  blockedFeature(project, 'F1', ['B1']);
  const lookup = lookupStandIn(project);
  const blockers = blockersStandIn(project);
  // Companion for the last assertion: a call of get-blockers.sh would be recorded.
  runBash([blockers.file.split(path.sep).join('/'), 'by-the-test']);
  lookup.fail(true);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let worker: Worker | undefined;
  try {
    let port = rig.worker.port;
    const post = async (on: number, fid: string) => {
      const reply = await request(on, 'POST', `/api/features/proj/${fid}/start`);
      assert.equal(reply.status, 202, reply.text);
    };
    // A new worker asks the code platform again: an answer is kept for 5 minutes.
    const restart = async (whileOff: () => void = () => undefined) => {
      await (worker ?? rig.worker).stop();
      whileOff();
      worker = await rig.again();
      port = worker.port;
    };

    await post(port, 'F1');
    await post(port, 'S1');
    await built(rig, 'S1');
    const failed = await cardSaying(port, 'proj', 'F1', /Base feature/);
    assert.equal(failed.column, 'upNext');
    assert.equal(runOf(rig, 'F1'), undefined, 'a failed lookup never counts');
    assert.ok(lookup.calls().includes('feature/B1-live'), `the blocker's branch was looked up: ${lookup.calls().join(', ')}`);

    lookup.fail(false);
    // Counted while no worker is on: the new one asks as soon as it starts, maybe before this test runs on.
    let askedBefore = 0;
    await restart(() => (askedBefore = lookup.calls().length));
    await post(port, 'S2');
    await built(rig, 'S2');
    await cardSaying(port, 'proj', 'F1', WAITS);
    assert.ok(lookup.calls().length > askedBefore, 'the open PR was looked up');
    assert.equal(runOf(rig, 'F1'), undefined, 'its PR is not merged yet');

    squashOnMain(project);
    lookup.merged('feature/B1-live');
    await restart();
    await wake(port);
    await sayYes(port, 'B1');
    await built(rig, 'F1');
    assert.deepEqual(blockers.calls(), ['by-the-test'], 'the worker never calls get-blockers.sh');
  } finally {
    await worker?.stop();
    await rig.dispose();
  }
});

// Queues `fid` behind everything and waits for its build: the scheduler has then looked at all that is ahead of it.
async function sentinel(rig: Rig, fid: string): Promise<void> {
  await queue(rig, 'proj', fid);
  await built(rig, fid);
}

const setTask = (project: string, id: string, from: string, to: string): void => {
  const file = taskFile(project, id);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `the task file of ${id} holds "${from}"`);
  fs.writeFileSync(file, text.replace(from, to));
};

test('AC3 a blocker whose files cannot be read keeps the Feature waiting, and the card names the file', async () => {
  const project = runProject('proj', sentinels('S1'));
  // A folder where a file should be: it exists and cannot be read, on every system.
  for (const [blocker, file] of [['B1', 'progress.log'], ['B2', 'feature-state.md']] as const) {
    blockerFeature(project, blocker, 'Base feature', true);
    setTask(project, blocker, 'state: open', 'state: closed');
    const at = path.join(project, 'tasks', 'features', blocker, file);
    fs.rmSync(at);
    fs.mkdirSync(at);
  }
  blockedFeature(project, 'F1', ['B1']);
  blockedFeature(project, 'F2', ['B2']);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await queue(rig, 'proj', 'F2');
    await sentinel(rig, 'S1');
    await cardSaying(rig.worker.port, 'proj', 'F1', /tasks\/features\/B1\/progress\.log/);
    await cardSaying(rig.worker.port, 'proj', 'F2', /tasks\/features\/B2\/feature-state\.md/);
    assert.equal(runOf(rig, 'F1'), undefined);
    assert.equal(runOf(rig, 'F2'), undefined);
  } finally {
    await rig.dispose();
  }
});

test('AC8 no PR: only a closed task counts', async () => {
  const project = runProject('proj', sentinels('S1', 'S2', 'S3'));
  // B1 has no PR. B2 has an open PR and a closed task. B3 is nowhere: no Feature folder and no task file.
  blockerFeature(project, 'B1', 'Base feature', false);
  blockerFeature(project, 'B2', 'Shipped base', true);
  setTask(project, 'B2', 'state: open', 'state: closed');
  blockedFeature(project, 'F1', ['B1']);
  blockedFeature(project, 'F2', ['B2']);
  blockedFeature(project, 'F3', ['B3']);
  const lookup = lookupStandIn(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  const waiting = () => ['F1', 'F2', 'F3'].filter((fid) => runOf(rig, fid) === undefined);
  try {
    for (const fid of ['F1', 'F2', 'F3']) await queue(rig, 'proj', fid);
    await sentinel(rig, 'S1');
    await cardSaying(rig.worker.port, 'proj', 'F1', WAITS);
    await cardSaying(rig.worker.port, 'proj', 'F2', /Shipped base/);
    await cardSaying(rig.worker.port, 'proj', 'F3', /B3/);
    assert.deepEqual(waiting(), ['F1', 'F2', 'F3'], 'an open task, an open PR and no task file all keep waiting');

    // `status: done` with an open state is not closed.
    setTask(project, 'B1', 'state: open', 'state: open\nstatus: done');
    await sentinel(rig, 'S2');
    await cardSaying(rig.worker.port, 'proj', 'F1', WAITS);
    assert.deepEqual(waiting(), ['F1', 'F2', 'F3'], 'status done alone does not count');

    setTask(project, 'B1', 'state: open', 'state: closed');
    await built(rig, 'F1');
    await sentinel(rig, 'S3');
    assert.deepEqual(waiting(), ['F2', 'F3'], 'the others still wait');
    // Whether a blocker has a PR is the code platform's word, so one whose log names none is asked about too.
    assert.ok(lookup.calls().includes('feature/B1-live'), 'a blocker whose log names no PR is looked up');
    await waitFor(() => (lookup.calls().includes('feature/B2-live') ? true : undefined), 20000, 'the blocker with a PR is');
  } finally {
    await rig.dispose();
  }
});

const FIVE = ['S1', 'S2', 'S3', 'S4', 'S5'];
const BASE = branchOf('B1');

// F1 waits on B1, a Feature of five stories, each with its save on B1's branch.
function fiveStories(log: readonly string[] = []) {
  const project = runProject('proj', sentinels('S8', 'S9'));
  const shas = FIVE.map((sid) => save(project, BASE, sid));
  blockedFeature(project, 'B1', []);
  feature(project, 'B1', { stories: FIVE, log });
  blockedFeature(project, 'F1', ['B1']);
  return { project, shas };
}

const reasonOf = async (port: number, fid: string) => String((await queueItems(port)).find((i) => i.fid === fid)?.reason);

test('AC5 a blocker counts only once all of it is merged', async () => {
  const { project, shas } = fiveStories([prOpened(41)]);
  // Four of the five are in; the older script lists the PR that brought them.
  mergeCommit(project, shas[3] as string);
  const platform = branchPrs(project);
  platform.set(BASE, [pr(41, 'merged', shas[3] as string)]);
  lookupStandIn(project).merged(BASE, shas[3] as string);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await sentinel(rig, 'S8');
    assert.equal(runOf(rig, 'F1'), undefined, 'four of five is not merged');
    assert.match(await reasonOf(rig.worker.port, 'F1'), /^Starts after Feature B1 is merged/);

    mergeCommit(project, shas[4] as string);
    await wake(rig.worker.port);
    await sayYes(rig.worker.port, 'B1');
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC6 the first of two merged PRs frees nobody', async () => {
  const { project, shas } = fiveStories([prOpened(41)]);
  squash(project, shas[2] as string);
  const platform = branchPrs(project);
  platform.set(BASE, [pr(41, 'merged', shas[2] as string), pr(42, 'open', shas[4] as string)]);
  assert.deepEqual(platform.listed(BASE).map((p) => p.state), ['merged', 'open'], 'companion: the merged one is listed first');
  lookupStandIn(project).merged(BASE, shas[2] as string);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await sentinel(rig, 'S8');
    assert.equal(runOf(rig, 'F1'), undefined, 'the second PR is open');
    assert.match(await reasonOf(rig.worker.port, 'F1'), /^Starts after Feature B1 is merged/);
  } finally {
    await rig.dispose();
  }
});

test('AC9 a Feature being built holds the one that waits', async () => {
  const { project, shas } = fiveStories();
  // Three of the five are in; the other two are being built, on B1's branch in its own folder.
  mergeCommit(project, shas[2] as string);
  worktree(project, BASE);
  // A terminal session heard 29 minutes ago: somebody is at work on them.
  heartbeat(project, 'B1', 29);
  branchPrs(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await sentinel(rig, 'S8');
    // F1 has its approved plan and a slot is free: only B1 holds it.
    assert.equal(runOf(rig, 'F1'), undefined, 'three of five is not merged');
    assert.match(await reasonOf(rig.worker.port, 'F1'), /^Starts after Feature B1 is merged/);
    const base = await shownCard(rig.worker.port, 'proj', 'B1');
    assert.deepEqual([base.column, base.lane], ['running', 'running']);
    assert.match(base.line, /^3 of 5 merged · /);

    mergeCommit(project, shas[4] as string);
    await wake(rig.worker.port);
    await sayYes(rig.worker.port, 'B1');
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC5 a closed task frees nobody while some of its stories are on main', async () => {
  const project = runProject('proj', sentinels('S8'));
  // B1 has one of its two stories on main, B2 none; neither has a PR, and both tasks are closed.
  const first = save(project, branchOf('B1'), 'SA1');
  save(project, branchOf('B1'), 'SA2');
  mergeCommit(project, first);
  save(project, branchOf('B2'), 'SB1');
  for (const [blocker, stories] of [['B1', ['SA1', 'SA2']], ['B2', ['SB1']]] as const) {
    blockedFeature(project, blocker, []);
    feature(project, blocker, { stories });
    setTask(project, blocker, 'state: open', 'state: closed');
  }
  blockedFeature(project, 'F1', ['B1']);
  blockedFeature(project, 'F2', ['B2']);
  branchPrs(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await sentinel(rig, 'S8');
    assert.equal(runOf(rig, 'F1'), undefined, 'part of B1 is on main: closing its task is not enough');
  } finally {
    await rig.dispose();
  }
});

test('AC10 a closed task is no Yes', async () => {
  const project = runProject('proj', sentinels('S8'));
  mergedFeature(project, 'B1', 'Feature B1', ['b-1']);
  closeTask(project, 'B1');
  // B2 finished with no PR and none of its stories on main; B3 is no Feature here, only a task.
  blockedFeature(project, 'B2', []);
  feature(project, 'B2', { stories: ['two-1'], log: ['event=run-finished phase=shipping'] });
  save(project, branchOf('B2'), 'two-1');
  closeTask(project, 'B2');
  writeTask(project, 'B3', 'A chore');
  closeTask(project, 'B3');
  waiter(project, 'F1', 'Waits for merged', ['B1']);
  waiter(project, 'F2', 'Waits for no PR', ['B2']);
  waiter(project, 'F3', 'Waits for a chore', ['B3']);
  branchPrs(project);
  assert.deepEqual(readTrackerItems(project).filter((i) => ['B1', 'B2', 'B3'].includes(i.id)).map((i) => i.state),
    ['closed', 'closed', 'closed'], 'the three tasks read as closed');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    for (const fid of ['F1', 'F2', 'F3']) await queue(rig, 'proj', fid);
    await built(rig, 'F2');
    await built(rig, 'F3');
    await sentinel(rig, 'S8');
    assert.equal(runOf(rig, 'F1'), undefined, 'B1 is merged and its task closed: that is no Yes');
    assert.match(await reasonOf(rig.worker.port, 'F1'), /^Starts after Feature B1 is /);
  } finally {
    await rig.dispose();
  }
});
