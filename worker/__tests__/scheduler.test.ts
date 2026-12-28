// Which Feature of Up next starts, and when (story 6j2VRh5Jr3ChMJM2: AC1, AC2, AC6, AC9, AC10; story
// 6jG5GQRCQP6Hc7H2: AC4, AC5, AC6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allGone } from './control-helpers.js';
import { answer, answerIds, asking, cardWhen, closeTask, DAY_MS, heartbeat, mergedFeature, named, sayYes, waiter, words } from './finished-helpers.js';
import { branchOf, branchPrs, feature, mergeCommit, saveIn, worktree } from './proof-helpers.js';
import { cleanup, git, ownFolder, request, spawnWorkerExpectExit, tempHome } from './helpers.js';
import { features, runProject, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import {
  addOrigin, blockedFeature, blockerFeature, board, built, builtFids, cardOf, cardSaying, eventually, finish, finishingScript, lookedAt,
  lookupStandIn, NOT_QUEUED, NO_PR, putQueue, queue, queueFile, queueItems, READY, runOf, wake,
} from './queue-helpers.js';
import { featureState, RUNNING_S1 } from './sse.js';
import { isAlive } from './stub.js';

test('AC1 a started Feature leaves the file and is read from its state', async () => {
  const project = runProject('proj', features('F1', 'F3'));
  blockerFeature(project, 'B1', 'Base feature', true);
  blockedFeature(project, 'F2', ['B1']);
  lookupStandIn(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    assert.equal(await queue(rig, 'proj', 'F2'), 1, 'a waiting Feature takes the first place');
    await cardSaying(rig.worker.port, 'proj', 'F2', 'Starts after Base feature is merged');
    assert.match(queueFile(rig.home), /"F2"/, 'a waiting Feature is in queue.json');

    // F1 is behind one that waits, and is not held up by it.
    await queue(rig, 'proj', 'F1');
    const record = await built(rig, 'F1');
    await eventually(() => (queueFile(rig.home).includes('"F1"') ? undefined : true), 'F1 leaves queue.json the moment it starts', () => queueFile(rig.home));
    assert.match(queueFile(rig.home), /"F2"/, 'the waiting one stays');
    assert.deepEqual((await queueItems(rig.worker.port)).map((i) => [i.project, i.fid, i.position]), [['proj', 'F2', 1]]);

    // Approved, but never put in Up next: it is not started, although slots are free and the scheduler has run.
    assert.equal(runOf(rig, 'F3'), undefined, 'only entries of the queue are started');
    const idle = await cardOf(rig.worker.port, 'proj', 'F3');
    assert.deepEqual([idle.column, idle.status, idle.position], ['upNext', NOT_QUEUED, null]);

    // What runs is read from git: with every worker list gone, its own branch and folder still show it in Running.
    git(project, ['worktree', 'add', '-q', '-b', 'feature/F1-live', path.join(path.dirname(project), 'F1-work'), 'main']);
    const state = path.join(project, 'tasks', 'features', 'F1', 'feature-state.md');
    fs.writeFileSync(state, featureState([RUNNING_S1]));
    fs.rmSync(path.join(rig.home, 'queue.json'));
    fs.rmSync(path.join(rig.home, 'runs.json'));
    assert.ok(isAlive(record.pid), 'the build is still on');
    const running = await cardOf(rig.worker.port, 'proj', 'F1');
    assert.deepEqual([running.column, running.position], ['running', null]);
  } finally {
    await rig.dispose();
  }
});

test('AC2 with the default of 5 slots five Features build at once, and the sixth starts when one has its PR open', async () => {
  const fids = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
  const project = runProject('proj', features(...fids, 'F7'));
  const rig = await startRig({ stub: { script: finishingScript() }, projects: { proj: project } });
  rig.stub.noteOthers();
  try {
    for (const fid of fids) await queue(rig, 'proj', fid);
    for (const fid of fids.slice(0, 5)) await built(rig, fid);
    assert.deepEqual(await lookedAt(rig, 'proj', project, 'F7'), ['F6'], 'the scheduler has looked at the sixth and left it in Up next');
    const waiting = await cardSaying(rig.worker.port, 'proj', 'F6', READY);
    assert.equal(waiting.position, 1);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 5, total: 5 });
    assert.equal(runOf(rig, 'F6'), undefined, 'the sixth waits');

    finish(rig, 'F1');
    const sixth = await built(rig, 'F6');
    const first = runOf(rig, 'F1');
    assert.equal(sixth.alive.includes(first!.pid), false, 'it started only once the first program was gone');
    assert.equal(sixth.alive.length, 4, 'the four others were still building');
  } finally {
    await rig.dispose();
  }
});

test('AC2 AC9 run-finished without a PR frees the slot, and the card asks for its task to be closed', async () => {
  const rig = await startRig({ stub: { script: finishingScript('run-finished') }, settings: { slots: 1 }, projects: { proj: runProject('proj', features('F1', 'F2')) } });
  rig.stub.noteOthers();
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    await cardSaying(rig.worker.port, 'proj', 'F2', READY);
    finish(rig, 'F1');
    const second = await built(rig, 'F2');
    assert.equal(second.alive.includes(first.pid), false);
    const done = await cardOf(rig.worker.port, 'proj', 'F1');
    assert.deepEqual([done.column, done.status], ['needsYou', NO_PR]);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 1 }, 'only the second holds a slot');
  } finally {
    await rig.dispose();
  }
});

test('AC2 a run whose turn ends with no PR and no run-finished keeps its slot', async () => {
  const projects = { proj: runProject('proj', features('F1', 'F2', 'F3', 'F4')) };
  const rig = await startRig({ stub: { script: finishingScript(null) }, settings: { slots: 2 }, projects });
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    // Each program reads this file as it starts: F1 ends its turn with nothing written, the later ones open a PR.
    fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify({ script: finishingScript() }));
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await queue(rig, 'proj', 'F3');
    await queue(rig, 'proj', 'F4');
    finish(rig, 'F1');
    await allGone([first.pid], 'the first program is gone');
    finish(rig, 'F2');
    await built(rig, 'F3');
    const fourth = await cardSaying(rig.worker.port, 'proj', 'F4', READY);
    assert.equal(fourth.position, 1);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 2, total: 2 }, 'the ended run without a PR still holds its slot');
    assert.equal(runOf(rig, 'F4'), undefined);
  } finally {
    await rig.dispose();
  }
});

test('AC2 a run that ends tries again at once a start that was held back', async () => {
  const projects = { proj: runProject('proj'), shop: runProject('shop', features('F2')) };
  const origin = addOrigin(projects.shop);
  const url = git(projects.shop, ['remote', 'get-url', 'origin']).trim();
  git(projects.shop, ['remote', 'set-url', 'origin', path.join(origin.folder, 'gone.git')]);
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 2 }, projects });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await queue(rig, 'shop', 'F2');
    // A failed fetch holds the start back for a minute, longer than this test waits for anything.
    await cardSaying(rig.worker.port, 'shop', 'F2', /could not be fetched/);
    git(projects.shop, ['remote', 'set-url', 'origin', url]);
    finish(rig, 'F1');
    await built(rig, 'F2');
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC2 a build started in a terminal takes no slot', async () => {
  const project = runProject('proj', { F1: {}, T1: { story: RUNNING_S1 } });
  fs.writeFileSync(path.join(project, 'tasks', 'features', 'T1', 'progress.log'), `[harness] ts=${new Date().toISOString()} feature=T1 event=story-started phase=coding\n`);
  ownFolder(project, 'feature/T1-live');
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    assert.equal((await cardOf(rig.worker.port, 'proj', 'T1')).column, 'running', 'the terminal build shows as running');
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 0, total: 1 });
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC2 a queued Feature is checked again before its start: allowCommitPush turned off since keeps it waiting', async () => {
  const projects = { proj: runProject('proj', features('F1', 'F2')) };
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    const settings = path.join(rig.home, 'settings.json');
    const before = JSON.parse(fs.readFileSync(settings, 'utf8')) as object;
    fs.writeFileSync(settings, JSON.stringify({ ...before, allowCommitPush: false }));
    finish(rig, 'F1');
    const card = await cardSaying(rig.worker.port, 'proj', 'F2', /allowCommitPush/);
    assert.equal(card.column, 'upNext');
    assert.equal(runOf(rig, 'F2'), undefined);
  } finally {
    await rig.dispose();
  }
});

// A project one commit behind its origin, and a second project whose Feature shows that the scheduler has run.
async function behindRig(prepare: (folder: string) => void) {
  const shop = runProject('shop');
  const origin = addOrigin(shop);
  const pushed = origin.push('new.txt');
  prepare(shop);
  const rig = await startRig({ stub: { hold: true }, projects: { shop, other: runProject('other', features('S1', 'S2')) } });
  return { shop, pushed, rig, dispose: async () => { await rig.dispose(); cleanup(origin.folder); } };
}

// Everything in the folder that an update could move or change.
const snapshot = (folder: string) => ({
  status: git(folder, ['status', '--porcelain']),
  branch: git(folder, ['rev-parse', '--abbrev-ref', 'HEAD']),
  head: git(folder, ['rev-parse', 'HEAD']),
  main: git(folder, ['rev-parse', 'main']),
  ignoreFile: fs.readFileSync(path.join(folder, '.gitignore'), 'utf8'),
  newFile: fs.existsSync(path.join(folder, 'new.txt')),
});

// Queues shop's F1 and then a sentinel; once the sentinel builds, F1 has been looked at and left.
async function leftAlone(rig: Rig, shop: string, says: RegExp): Promise<void> {
  const before = snapshot(shop);
  await queue(rig, 'shop', 'F1');
  await queue(rig, 'other', 'S1');
  await built(rig, 'S1');
  const card = await cardSaying(rig.worker.port, 'shop', 'F1', says);
  assert.equal(card.column, 'upNext');
  assert.equal(card.position, 1);
  assert.equal(runOf(rig, 'F1'), undefined, 'nothing is started');
  assert.deepEqual(snapshot(shop), before, 'nothing in the folder changed');
}

test('AC6 a dirty folder is left alone, with the reason', async () => {
  const { shop, pushed, rig, dispose } = await behindRig((folder) => fs.appendFileSync(path.join(folder, '.gitignore'), 'mine\n'));
  try {
    await leftAlone(rig, shop, /change|uncommitted|not clean|commit/i);
    // Companion: with the change gone it starts, from the new main, so the change was all that held it.
    git(shop, ['checkout', '-q', '--', '.gitignore']);
    await wake(rig.worker.port);
    assert.equal((await built(rig, 'F1')).head, pushed);
  } finally {
    await dispose();
  }
});

test('AC6 a folder on another branch is left alone, with the reason', async () => {
  const { shop, pushed, rig, dispose } = await behindRig((folder) => git(folder, ['checkout', '-q', '-b', 'feature/own']));
  try {
    await leftAlone(rig, shop, /feature\/own/);
    assert.match((await cardOf(rig.worker.port, 'shop', 'F1')).status, /main/, 'the card says what to switch to');
    git(shop, ['checkout', '-q', 'main']);
    await wake(rig.worker.port);
    assert.equal((await built(rig, 'F1')).head, pushed);
  } finally {
    await dispose();
  }
});

test('AC2 a main that cannot be fast-forwarded is left alone, with the reason', async () => {
  const { shop, rig, dispose } = await behindRig((folder) => {
    fs.writeFileSync(path.join(folder, 'local.txt'), 'local\n');
    git(folder, ['add', 'local.txt']);
    git(folder, ['commit', '-q', '-m', 'local only']);
  });
  try {
    await leftAlone(rig, shop, /main/);
  } finally {
    await dispose();
  }
});

test('AC1 a parked entry stays in the worker\'s list with no number and is never started', async () => {
  const projects = { proj: runProject('proj', features('F1', 'F2', 'F3')) };
  // With allowCommitPush off at first nothing starts, so the numbers can be read.
  const rig = await startRig({ stub: { hold: true }, settings: { allowCommitPush: false }, projects });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await rig.worker.stop();
    const items = [{ project: 'proj', fid: 'F1', parked: true }, { project: 'proj', fid: 'F2' }];
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items }));
    next = await rig.again();
    const parked = await cardOf(next.port, 'proj', 'F1');
    assert.deepEqual([parked.column, parked.position], ['parked', null]);
    const behind = await cardOf(next.port, 'proj', 'F2');
    assert.deepEqual([behind.column, behind.position], ['upNext', 1]);

    const settings = path.join(rig.home, 'settings.json');
    const before = JSON.parse(fs.readFileSync(settings, 'utf8')) as object;
    fs.writeFileSync(settings, JSON.stringify({ ...before, allowCommitPush: true }));
    // A new entry at the end: once it builds, the scheduler has been past the two ahead of it.
    const reply = await request(next.port, 'POST', '/api/features/proj/F3/start');
    assert.equal(reply.status, 202, reply.text);
    await built(rig, 'F3');
    await built(rig, 'F2');
    assert.equal(runOf(rig, 'F1'), undefined, 'the parked one is not started, though slots are free');
    assert.match(queueFile(rig.home), /"F1"/, 'it stays in the list');
    assert.equal((await cardOf(next.port, 'proj', 'F1')).position, null);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC2 with no origin the build starts from the local main, and the card says there is no origin', async () => {
  const lone = runProject('lone');
  const shop = runProject('shop');
  const origin = addOrigin(shop);
  const rig = await startRig({ stub: { hold: true }, projects: { lone, shop } });
  try {
    await queue(rig, 'lone', 'F1');
    assert.equal((await built(rig, 'F1')).head, git(lone, ['rev-parse', 'main']));
    await cardSaying(rig.worker.port, 'lone', 'F1', /origin/i);
    // Companion: a project that has an origin does not say so.
    await rig.started('shop', 'F1');
    assert.doesNotMatch((await cardOf(rig.worker.port, 'shop', 'F1')).status, /origin/i);
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC6 a new file git does not ignore holds the start back', async () => {
  const { shop, pushed, rig, dispose } = await behindRig((folder) => fs.writeFileSync(path.join(folder, 'mine.txt'), 'mine\n'));
  try {
    await leftAlone(rig, shop, /change|uncommitted|untracked|not clean|commit/i);
    fs.rmSync(path.join(shop, 'mine.txt'));
    await wake(rig.worker.port);
    assert.equal((await built(rig, 'F1')).head, pushed);
  } finally {
    await dispose();
  }
});

test('AC6 changed and new files under tasks/ do not hold the start back', async () => {
  const project = runProject('proj');
  // Here git tracks tasks/, so what the worker and the runs write there shows as changes.
  fs.writeFileSync(path.join(project, '.gitignore'), '.claude/\n');
  git(project, ['add', '.gitignore', 'tasks']);
  git(project, ['commit', '-q', '-m', 'tasks tracked']);
  const origin = addOrigin(project);
  const pushed = origin.push('new.txt');
  fs.appendFileSync(path.join(project, 'tasks', 'issues', 'F1.md'), 'changed\n');
  fs.writeFileSync(path.join(project, 'tasks', 'notes.md'), 'new\n');
  const changes = git(project, ['status', '--porcelain', '--untracked-files=all']);
  assert.match(changes, /M tasks\/issues\/F1\.md/, 'companion: a changed file');
  assert.match(changes, /\?\? tasks\/notes\.md/, 'companion: a new file');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    assert.equal((await built(rig, 'F1')).head, pushed);
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC2 a Feature that holds a slot is started again in its own, and no other takes it', async () => {
  const projects = { proj: runProject('proj', features('F1', 'F2')) };
  const rig = await startRig({ stub: { script: finishingScript(null) }, settings: { slots: 1 }, projects });
  try {
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    // The turn ends with no PR and no run-finished, and the program goes.
    finish(rig, 'F1');
    await allGone([first.pid], 'the first program is gone');
    // The next program stays on.
    fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify({ hold: true }));
    let last = '';
    // Until the worker has seen the run end it may still answer 409.
    await eventually(async () => {
      const reply = await rig.start('proj', 'F1');
      last = reply.text;
      return reply.status === 202 ? true : undefined;
    }, 'F1 is accepted again', () => `; last answer: ${last}`);
    await eventually(() => rig.stub.runs([first.pid]).find((r) => rig.stub.stdin(r).includes('--resume F1"')), 'F1 starts again');
    const waiting = await cardSaying(rig.worker.port, 'proj', 'F2', READY);
    assert.equal(runOf(rig, 'F2'), undefined, 'the waiting one does not take the slot');
    assert.equal(waiting.position, 1);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 1, total: 1 });
  } finally {
    await rig.dispose();
  }
});

test('AC2 a slots setting that is not a whole number from 1 to 5 stops the worker at start, naming it', async () => {
  for (const slots of [0, 6, 1.5, '3']) {
    const home = tempHome();
    try {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ slots }));
      const exited = await spawnWorkerExpectExit({ home });
      assert.equal(exited.code, 1, `slots ${JSON.stringify(slots)}`);
      assert.match(exited.stderr, /slots/, `slots ${JSON.stringify(slots)}`);
    } finally {
      cleanup(path.dirname(home));
    }
  }
});

test('AC10 no task file, no start, and the card says why', async () => {
  const project = runProject('proj', { F1: { task: false }, S1: {} });
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await queue(rig, 'proj', 'S1');
    await built(rig, 'S1');
    const card = await cardSaying(rig.worker.port, 'proj', 'F1', /F1\.md/);
    assert.deepEqual([card.column, card.position], ['upNext', 1]);
    assert.equal(runOf(rig, 'F1'), undefined);
    assert.deepEqual(builtFids(rig, ['F1', 'S1']), ['S1']);

    // Adding the file, a change under tasks/, is all it takes.
    writeTask(project, 'F1');
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

// B1, "Feature B1", is merged; F2 waits for it.
function waitsForMerged(when?: number): string {
  const project = runProject('proj', features('S8', 'S9', 'S10'));
  mergedFeature(project, 'B1', 'Feature B1', ['b-1'], when);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  return project;
}

const reasonOf = async (port: number, fid: string): Promise<string> =>
  String((await queueItems(port)).find((i) => i.fid === fid)?.reason);

async function reasonBecomes(port: number, fid: string, wanted: RegExp): Promise<void> {
  let last = '';
  await eventually(async () => {
    last = await reasonOf(port, fid);
    return wanted.test(last) ? true : undefined;
  }, `${fid} waits saying ${String(wanted)}`, () => `; it says "${last}"`);
}

// Queues `fid` behind everything and waits for its build: the scheduler has then looked at all that is ahead of it.
async function sentinel(rig: Rig, fid: string): Promise<void> {
  await queue(rig, 'proj', fid);
  await built(rig, fid);
}

test('AC4 a Yes lets the next one start, with its plan and its turn', async () => {
  const project = waitsForMerged();
  waiter(project, 'F3', 'Not approved', ['B1']);
  writeTask(project, 'B9', 'Other');
  waiter(project, 'F4', 'Two blockers', ['B1', 'B9']);
  waiter(project, 'F5', 'No slot', ['B1']);
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 3 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    // Two looks of the scheduler, each with a slot free for Dark mode.
    await sentinel(rig, 'S8');
    await sentinel(rig, 'S9');
    assert.equal(runOf(rig, 'F2'), undefined, 'nothing starts without the Yes');

    for (const fid of ['F3', 'F4', 'F5']) await queue(rig, 'proj', fid);
    const state = path.join(project, 'tasks', 'features', 'F3', 'feature-state.md');
    fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('plan-approved: yes', 'plan-approved: no'));
    const items = ['F3', 'F4', 'F2', 'F5'].map((fid) => ({ project: 'proj', fid }));
    assert.equal((await putQueue(port, { items })).status, 200);

    await sayYes(port, 'B1');
    await built(rig, 'F2');
    await reasonBecomes(port, 'F3', /the plan of F3 is not approved yet/);
    await reasonBecomes(port, 'F4', /^Starts after Other is merged/);
    await reasonBecomes(port, 'F5', new RegExp(`^${READY}$`));
    const saved = JSON.parse(fs.readFileSync(path.join(rig.home, 'runs.json'), 'utf8')) as { runs: { fid: string }[] };
    assert.deepEqual(saved.runs.map((r) => r.fid).sort(), ['F2', 'S8', 'S9']);
  } finally {
    await rig.dispose();
  }
});

test('AC5 a No keeps it waiting until the new story is merged too', async () => {
  const project = waitsForMerged(Date.now() - 2 * DAY_MS);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    // Merged two days ago: without the question it would be in Completed.
    assert.equal((await asking(port, 'B1')).column, 'needsYou');

    await answer(port, 'B1', 'more');
    const no = await cardWhen(port, 'B1', 'the card says how to add more', (c) => words(c).includes('You want to add more to Feature B1.'));
    assert.deepEqual([no.column, no.lane], ['needsYou', 'completed']);
    assert.ok(words(no).includes("/implement B1 --add '<what you want>'"), words(no));
    assert.ok(answerIds(no).includes('yes'), 'the Yes is still offered');
    await sentinel(rig, 'S8');
    assert.equal(runOf(rig, 'F2'), undefined, 'a No starts nothing');

    // The new story is written down and built.
    const work = worktree(project, branchOf('B1'));
    feature(project, 'B1', { stories: ['b-1', 'b-2'] });
    named(project, 'B1', 'Feature B1');
    heartbeat(project, 'B1', 0);
    const building = await cardWhen(port, 'B1', 'Feature B1 is being built again', (c) => c.column === 'running');
    assert.equal(building.need, null);
    await sentinel(rig, 'S9');
    assert.equal(runOf(rig, 'F2'), undefined, 'it waits while the new story is built');

    saveIn(work, 'b-2');
    mergeCommit(project, branchOf('B1'));
    const again = await asking(port, 'B1');
    assert.equal(again.need?.text, 'Feature B1 is merged. Is it finished?');
    await sentinel(rig, 'S10');
    assert.equal(runOf(rig, 'F2'), undefined, 'the merge alone starts nothing');

    await sayYes(port, 'B1');
    await built(rig, 'F2');
  } finally {
    await rig.dispose();
  }
});

test('AC6 no click, no start', async () => {
  const project = waitsForMerged(Date.now() - 2 * DAY_MS);
  closeTask(project, 'B1');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await queue(rig, 'proj', 'F2');
    await rig.worker.stop();
    next = await rig.again();
    const reply = await request(next.port, 'POST', '/api/features/proj/S8/start');
    assert.equal(reply.status, 202, reply.text);
    await built(rig, 'S8');
    assert.equal(runOf(rig, 'F2'), undefined, 'nothing starts without the person');
    assert.equal(rig.stub.runs().length, 1, 'only the one behind it');

    // It could start all along: the Yes is all it lacked.
    await sayYes(next.port, 'B1');
    await built(rig, 'F2');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

// Story #6jG5GQg448pJxmJ2: a PR or a finish from before the last added story does not end the build.
test('AC8 a parked build of an added story stays in the worker\'s list, whatever its old pull request says', async () => {
  // F1 has a story to build beside a merged one; F2 has its only story committed.
  const project = runProject('proj', {
    F1: { story: 'story S0: status=committed title=Old blockers= attempts=1 merged=7\nstory S1: status=pending title=New blockers= attempts=0' },
    F2: { story: 'story S1: status=committed title=First blockers= commit=abc1234 attempts=1' },
  });
  const line = (fid: string, event: string): string =>
    `[harness] ts=2026-12-10T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #7"\n`;
  const log = (fid: string): string => path.join(project, 'tasks', 'features', fid, 'progress.log');
  fs.writeFileSync(log('F1'), line('F1', 'pr-opened') + line('F1', 'run-finished') + line('F1', 'story-added'));
  // F2 has no story added since: it is over, so it shows that the parked entries have been looked at.
  fs.writeFileSync(log('F2'), line('F2', 'story-added') + line('F2', 'pr-opened') + line('F2', 'run-finished'));
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await rig.worker.stop();
    const items = [{ project: 'proj', fid: 'F1', parked: true }, { project: 'proj', fid: 'F2', parked: true }];
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items }));
    next = await rig.again();
    await eventually(() => (queueFile(rig.home).includes('"F2"') ? undefined : true), 'the one that is over leaves the list');
    assert.match(queueFile(rig.home), /"F1"/, 'the one with a story added since stays parked');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});
