// What happens to an entry of Up next while it waits (story 6j2VRh5Jr3ChMJM2: AC1, AC2, AC4, AC7), also once it has its
// own branch and folder (story 6jG5GQMCRg2xXqGR: AC10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, git, request } from './helpers.js';
import { claimFeature, features, runProject, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import {
  addOrigin, blockedFeature, blockerFeature, built, cardOf, cardSaying, eventually, finish, finishingScript, NO_PR, putQueue, queue,
  queueFile, READY, runOf,
} from './queue-helpers.js';
import { branchPrs, mergeCommit, pr, saveIn, worktree } from './proof-helpers.js';
import { featureState, PENDING_S1, RUNNING_S1 } from './sse.js';

const featureDir = (project: string, fid: string) => path.join(project, 'tasks', 'features', fid);

const logEvent = (project: string, fid: string, event: string) =>
  fs.appendFileSync(path.join(featureDir(project, fid), 'progress.log'), `[harness] ts=2026-12-23T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #1"\n`);

test('AC4 a Feature in Up next is in that column with its number, whatever its older files say', async () => {
  const project = runProject('proj', features('F1', 'F2', 'F3', 'F4'));
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    for (const fid of ['F2', 'F3', 'F4']) await queue(rig, 'proj', fid);
    const state = (fid: string, story: string) => fs.writeFileSync(path.join(featureDir(project, fid), 'feature-state.md'), featureState([story]).replace(/F1/g, fid));
    state('F2', RUNNING_S1);
    state('F3', 'story S1: status=stuck title=First story blockers= attempts=3');
    for (const [fid, position] of [['F2', 1], ['F3', 2], ['F4', 3]] as const) {
      const card = await cardOf(rig.worker.port, 'proj', fid);
      assert.deepEqual([card.column, card.position, card.status], ['upNext', position, READY], fid);
    }
  } finally {
    await rig.dispose();
  }
});

test('AC4 a waiting Feature that a terminal build left stuck or with a question says so, not Ready', async () => {
  const project = runProject('proj', features('F1', 'F2', 'F3'));
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    for (const fid of ['F2', 'F3']) await queue(rig, 'proj', fid);
    // Since they were queued, a terminal build has written to both.
    for (const fid of ['F2', 'F3']) {
      const line = `[harness] ts=${new Date().toISOString()} feature=${fid} event=story-started phase=coding\n`;
      fs.appendFileSync(path.join(featureDir(project, fid), 'progress.log'), line);
    }
    const stuck = featureState(['story S1: status=stuck title=First story blockers= attempts=3']).replace(/F1/g, 'F2');
    fs.writeFileSync(path.join(featureDir(project, 'F2'), 'feature-state.md'), stuck);
    fs.writeFileSync(path.join(featureDir(project, 'F3'), 'questions.json'), '[{"id":"q1","text":"Which?","answer":null}]');
    for (const [fid, position, status] of [['F2', 1, 'Stuck'], ['F3', 2, 'Question']] as const) {
      const card = await cardOf(rig.worker.port, 'proj', fid);
      assert.deepEqual([card.column, card.position, card.status], ['upNext', position, status], fid);
    }
  } finally {
    await rig.dispose();
  }
});

test('AC1 a Feature that was finished or has its PR open leaves Up next without a build', async () => {
  const project = runProject('proj', features('F1', 'F2', 'F3'));
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    await queue(rig, 'proj', 'F3');
    logEvent(project, 'F2', 'pr-opened');
    logEvent(project, 'F3', 'run-finished');
    await eventually(() => (/"F[23]"/.test(queueFile(rig.home)) ? undefined : true), 'both leave queue.json', () => queueFile(rig.home));
    assert.equal((await cardOf(rig.worker.port, 'proj', 'F2')).column, 'inPr');
    assert.equal((await cardOf(rig.worker.port, 'proj', 'F3')).status, NO_PR);
    assert.equal(runOf(rig, 'F2'), undefined);
    assert.equal(runOf(rig, 'F3'), undefined);
  } finally {
    await rig.dispose();
  }
});

test('AC10 your place in the list beats a branch and folder, a PR beats your place', async () => {
  const fids = ['F1', 'F2', 'F3', 'F4'];
  // Each has its own story id, as real Features do: a save names its story by the id alone.
  const own = (fid: string) => [fid, { story: PENDING_S1.replace('story S1:', `story S-${fid}:`) }] as const;
  const project = runProject('proj', Object.fromEntries(['F0', ...fids].map(own)));
  const platform = branchPrs(project);
  // Each has its own branch and folder, with its one story saved.
  const work = Object.fromEntries(fids.map((fid) => {
    const folder = worktree(project, `feature/${fid}-live`);
    return [fid, { folder, head: saveIn(folder, `S-${fid}`) }];
  }));
  // F3's work is in an open PR, with no line in its log.
  platform.set('feature/F3-live', [pr(41, 'open', work['F3']!.head)]);
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  const shown = async (fid: string) => {
    const card = await cardOf(rig.worker.port, 'proj', fid);
    return [card.column, card.position];
  };
  const columnIs = (fid: string, column: string, what: string) =>
    eventually(async () => ((await shown(fid))[0] === column ? true : undefined), what);
  try {
    // With no place in the list, the branch and folder put each in Running, and the PR puts F3 in In PR.
    await columnIs('F3', 'inPr', 'companion: F3 has its open PR');
    for (const fid of ['F1', 'F2', 'F4']) assert.deepEqual(await shown(fid), ['running', null], `${fid}: not in the list`);

    await queue(rig, 'proj', 'F0');
    await built(rig, 'F0');
    for (const fid of fids) await queue(rig, 'proj', fid);
    for (const fid of ['F1', 'F2', 'F4']) assert.deepEqual(await shown(fid), ['upNext', fids.indexOf(fid) + 1], `${fid}: in line`);
    assert.match(queueFile(rig.home), /"F3"/, 'companion: F3 is listed too');
    assert.equal((await shown('F3'))[0], 'inPr', 'F3: its open PR beats its place');

    // F4 is put aside, as a Park leaves it.
    const file = path.join(rig.home, 'queue.json');
    const saved = JSON.parse(queueFile(rig.home)) as { items: ReadonlyArray<{ fid: string }> };
    const items = saved.items.map((item) => (item.fid === 'F4' ? { ...item, parked: true } : item));
    fs.writeFileSync(file, JSON.stringify({ ...saved, items }));
    assert.deepEqual(await shown('F4'), ['upNext', null], 'F4: parked, although its branch and folder are there');
    mergeCommit(project, work['F4']!.head);
    await columnIs('F4', 'merged', 'F4: merged beats its place');

    // Its turn comes: F1 starts and is then in Running.
    finish(rig, 'F0');
    await built(rig, 'F1');
    await columnIs('F1', 'running', 'F1 is Running once it has started');
    assert.deepEqual(await shown('F2'), ['upNext', 1], 'the next in line waits');
  } finally {
    await rig.dispose();
  }
});

// A project one commit behind its origin.
function behind(prepare: (folder: string) => void = () => undefined) {
  const shop = runProject('shop', features('F1', 'F2'));
  prepare(shop);
  const origin = addOrigin(shop);
  return { shop, origin };
}

test('AC2 a folder cleaned by hand is noticed without a change under tasks/', async () => {
  const { shop, origin } = behind();
  fs.writeFileSync(path.join(shop, 'mine.txt'), 'mine\n');
  const rig = await startRig({ stub: { hold: true }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await cardSaying(rig.worker.port, 'shop', 'F1', /uncommitted/);
    fs.rmSync(path.join(shop, 'mine.txt'));
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC2 a refused start is not tried again at every change under tasks/', async () => {
  const project = runProject('proj', { F1: { task: false } });
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  const bin = path.join(project, '.claude', 'skills', 'implement', 'bin');
  const calls = () => (fs.existsSync(path.join(bin, 'calls.log')) ? fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').length : 0);
  try {
    await queue(rig, 'proj', 'F1');
    // From here on every look at the claim is counted, and a terminal holds it.
    fs.writeFileSync(path.join(bin, 'feature-state.js'), "require('fs').appendFileSync(__dirname + '/calls.log', 'x');\nconsole.log('live F1: idle 0m');\n");
    claimFeature(project, 'a-terminal-session');
    const started = Date.now();
    writeTask(project, 'F1');
    await cardSaying(rig.worker.port, 'proj', 'F1', /terminal session/);
    for (let i = 0; i < 10; i += 1) {
      fs.writeFileSync(path.join(project, 'tasks', 'notes.md'), `${i}\n`);
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    const allowed = 2 + Math.floor((Date.now() - started) / 5000);
    assert.ok(calls() <= allowed, `${calls()} looks, at most ${allowed} expected`);
  } finally {
    await rig.dispose();
  }
});

// The fetch of this project waits until the file `go` is there.
function gatedFetch(project: string, folder: string) {
  const at = (name: string) => path.join(folder, name);
  const script = ['#!/bin/sh', 'here="$(dirname "$0")"', ': > "$here/waiting"', 'while [ ! -f "$here/go" ]; do sleep 0.1; done', 'exec git-upload-pack "$@"', ''];
  fs.writeFileSync(at('gate.sh'), script.join('\n'), { mode: 0o755 });
  git(project, ['config', 'remote.origin.uploadpack', `'${at('gate.sh').split(path.sep).join('/')}'`]);
  return { waiting: () => (fs.existsSync(at('waiting')) ? true : undefined), go: () => fs.writeFileSync(at('go'), '') };
}

test('AC7 a new order given during a fetch decides what starts', async () => {
  const { shop, origin } = behind();
  const gate = gatedFetch(shop, origin.folder);
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await eventually(gate.waiting, 'the fetch for F1 is on');
    await queue(rig, 'shop', 'F2');
    const reply = await putQueue(rig.worker.port, { items: [{ project: 'shop', fid: 'F2' }, { project: 'shop', fid: 'F1' }] });
    assert.equal(reply.status, 200, reply.text);
    gate.go();
    await built(rig, 'F2');
    assert.equal(runOf(rig, 'F1'), undefined, 'the one now second waits');
  } finally {
    gate.go();
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC7 a new order given during a merge lookup decides what starts', async () => {
  const project = runProject('proj', features('F1', 'F2'));
  blockerFeature(project, 'B1', 'Base feature', true);
  blockedFeature(project, 'F1', ['B1']);
  // The lookup answers "merged", once the file `go` is there.
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const at = (name: string) => path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  const head = git(project, ['rev-parse', 'refs/heads/feature/B1-live']);
  const merged = `echo '[{"number":7,"headSha":"${head}","mergedAt":"2026-12-10T10:00:00Z"}]'`;
  const script = ['#!/bin/bash', 'here="$(dirname "$0")"', ': > "$here/waiting"', 'while [ ! -f "$here/go" ]; do sleep 0.1; done', merged, ''];
  fs.writeFileSync(at('get-merged-pr.sh'), script.join('\n'), { mode: 0o755 });
  const rig = await startRig({ stub: { hold: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await eventually(() => (fs.existsSync(at('waiting')) ? true : undefined), 'the lookup for F1 is on');
    await queue(rig, 'proj', 'F2');
    const reply = await putQueue(rig.worker.port, { items: [{ project: 'proj', fid: 'F2' }, { project: 'proj', fid: 'F1' }] });
    assert.equal(reply.status, 200, reply.text);
    fs.writeFileSync(at('go'), '');
    await built(rig, 'F2');
    assert.equal(runOf(rig, 'F1'), undefined, 'the one now second waits');
  } finally {
    fs.writeFileSync(at('go'), '');
    await rig.dispose();
  }
});

test('AC2 a broken settings.json is said on the board without the path of the worker home', async () => {
  const rig = await startRig({ stub: { hold: true } });
  try {
    fs.writeFileSync(path.join(rig.home, 'settings.json'), '{');
    const reply = await request(rig.worker.port, 'GET', '/api/board');
    const warnings = (reply.json as { warnings: readonly string[] }).warnings;
    assert.ok(warnings.some((w) => w.includes('settings.json')), warnings.join('; '));
    for (const w of warnings) assert.ok(!w.includes(rig.home) && !w.includes(path.basename(path.dirname(rig.home))), w);
  } finally {
    await rig.dispose();
  }
});

test('AC1 an entry whose run was saved before a crash is taken out, not started again', async () => {
  const project = runProject('proj', features('F1', 'S1'));
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    await rig.worker.stop();
    const run = { project: 'proj', fid: 'F1', run: '11111111-2222-3333-4444-555555555555', pid: 999999, queued: 'stay-1', state: 'ended' };
    fs.writeFileSync(path.join(rig.home, 'runs.json'), JSON.stringify({ runs: [run] }));
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items: [{ project: 'proj', fid: 'F1', id: 'stay-1' }] }));
    next = await rig.again();
    await eventually(() => (queueFile(rig.home).includes('"F1"') ? undefined : true), 'F1 leaves queue.json', () => queueFile(rig.home));
    const reply = await request(next.port, 'POST', '/api/features/proj/S1/start');
    assert.equal(reply.status, 202, reply.text);
    await built(rig, 'S1');
    assert.equal(runOf(rig, 'F1'), undefined, 'it was built already');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC2 two workers on one home start one build for the last free slot', async () => {
  const project = runProject('proj', features('F1', 'F2'));
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  let other: Awaited<ReturnType<Rig['again']>> | undefined;
  rig.stub.noteOthers();
  try {
    other = await rig.again();
    const replies = await Promise.all([
      request(rig.worker.port, 'POST', '/api/features/proj/F1/start'),
      request(other.port, 'POST', '/api/features/proj/F2/start'),
    ]);
    for (const reply of replies) assert.equal(reply.status, 202, reply.text);
    const first = await eventually(() => rig.stub.runs()[0], 'one build starts');
    // Asked until one is told: the program is there before it has been sent its message.
    const on = await eventually(() => ['F1', 'F2'].find((fid) => runOf(rig, fid) !== undefined), 'the first is told its Feature');
    const waits = on === 'F1' ? 'F2' : 'F1';
    await cardSaying(rig.worker.port, 'proj', waits, READY);
    await cardSaying(other.port, 'proj', waits, READY);
    assert.equal(rig.stub.runs().length, 1);
    finish(rig, on);
    const second = await built(rig, waits);
    assert.equal(second.alive.includes(first.pid), false);
  } finally {
    await other?.stop();
    await rig.dispose();
  }
});
