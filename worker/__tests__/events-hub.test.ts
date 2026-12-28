import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { buildBoard } from '../lib/board.js';
import * as eventsModule from '../lib/events.js';
import { createEventHub } from '../lib/events.js';
import type { EventHub } from '../lib/events.js';
import type { Project } from '../lib/projects.js';
import { cleanup, git, tempRepoWithBranch } from './helpers.js';
import { SseParser, addFeature, issueText, featureState, featureStatePath, now, tempProject, waitFor, PENDING_S1 } from './sse.js';

function boardOf(projects: readonly Project[]) {
  return () => buildBoard(projects, { now: new Date(), workerRuns: new Set() });
}

// A client the hub writes to: a real stream, parsed as the browser would read it.
function client() {
  const stream = new PassThrough();
  const parser = new SseParser();
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => parser.push(chunk, now()));
  return { stream, parser };
}

function featureFrames(parser: SseParser) {
  return parser.frames.filter((f) => f.event === 'feature');
}

// A busy run saves several steps a second, and no card shows anything of them: the board of every project is not
// built for one.
test('a write to steps.jsonl tells of the step and builds no board', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const build = boardOf([{ id: 'proj', path: folder }]);
  let built = 0;
  const hub: EventHub = createEventHub({ board: () => (built += 1, build()) });
  const c = client();
  try {
    await hub.addClient(c.stream);
    const before = built;
    fs.appendFileSync(path.join(folder, 'tasks', 'features', 'F1', 'steps.jsonl'), '{"v":1,"n":1}\n');
    hub.notify({ project: 'proj', relPath: 'tasks/features/F1/steps.jsonl' });
    const detail = await waitFor(() => c.parser.frames.find((f) => f.event === 'detail'), 2000, 'the step news');
    assert.deepEqual(detail.data, { project: 'proj', fid: 'F1' });
    // Timing is the criterion: a board for this write would have been built by the debounce, long before now.
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(built, before, 'no board was built');
    // Companion: a write to any other file of the Feature still builds one.
    hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
    await waitFor(() => (built > before ? true : undefined), 2000, 'the board for the state file');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('a burst of writes gives one event with the last state (AC5)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const hub: EventHub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]) });
  const c = client();
  try {
    await hub.addClient(c.stream);
    assert.equal(c.parser.frames[0]?.event, 'board');
    const change = { project: 'proj', relPath: 'tasks/features/F1/feature-state.md' };
    const started = now();
    // Timing is the criterion: 20 writes spread over about 100 ms, the last one different from the rest.
    for (let i = 0; i < 20; i += 1) {
      const last = i === 19;
      const story = last
        ? 'story S1: status=stuck step=code title=First story blockers= attempts=3'
        : `story S1: status=running step=code title=First story blockers= attempts=${i + 1}`;
      fs.writeFileSync(featureStatePath(folder), featureState([story]));
      hub.notify(change);
      await new Promise((r) => setTimeout(r, 5));
    }
    const first = await waitFor(() => featureFrames(c.parser)[0], 1000, 'the feature event');
    assert.ok(first.at - started <= 1000, `the event arrived ${first.at - started} ms after the first write, limit 1000`);
    // Timing is the criterion: a second event, if the hub sent one, follows within a debounce or two.
    await new Promise((r) => setTimeout(r, 600));
    const frames = featureFrames(c.parser);
    assert.equal(frames.length, 1, 'a burst gives exactly one feature event');
    const data = frames[0]?.data as { fid: string; column: string; card: { stories: { sid: string; bar: string }[] } };
    assert.equal(data.fid, 'F1');
    assert.equal(data.column, 'needsYou', 'the event carries the last write (stuck), not an earlier one');
    assert.equal(data.card.stories[0]?.bar, 'stuck');

    // An edit that leaves the card as it was sends nothing: an unrelated header line.
    fs.writeFileSync(
      featureStatePath(folder),
      featureState(['story S1: status=stuck step=code title=First story blockers= attempts=3'], 'note: unrelated'),
    );
    hub.notify(change);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(featureFrames(c.parser).length, 1, 'an edit that changes nothing on the card sends nothing');

    // The hub is still live: a change that does alter the card is sent.
    fs.writeFileSync(featureStatePath(folder), featureState(['story S1: status=committed title=First story blockers= commit=aaaaaaa attempts=3']));
    hub.notify(change);
    await waitFor(() => (featureFrames(c.parser).length === 2 ? true : undefined), 1000, 'the event for a real change');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('pings keep the stream open and closed clients are dropped (AC6)', async () => {
  const hub = createEventHub({ board: boardOf([]), pingMs: 50 });
  const a = client();
  const b = client();
  try {
    await hub.addClient(a.stream);
    await hub.addClient(b.stream);
    assert.equal(hub.clientCount(), 2);
    const added = now();
    const ping = await waitFor(() => a.parser.comments.find((c) => c.text === ': ping'), 200, 'a ": ping" line');
    assert.ok(ping.at - added <= 200, `the first ping came ${ping.at - added} ms after the client joined`);
    assert.ok(b.parser.comments.some((c) => c.text === ': ping') || (await waitFor(() => b.parser.comments[0], 200, 'a ping for the second client')));

    a.stream.destroy();
    await waitFor(() => (hub.clientCount() === 1 ? true : undefined), 1000, 'the closed client to be dropped');
    b.stream.destroy();
    await waitFor(() => (hub.clientCount() === 0 ? true : undefined), 1000, 'the last closed client to be dropped');
    assert.equal(hub.clientCount(), 0);
  } finally {
    hub.close();
    a.stream.destroy();
    b.stream.destroy();
  }
});

test('the default ping is every 15000 ms (AC6)', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let hub: EventHub | undefined;
  const c = client();
  try {
    hub = createEventHub({ board: boardOf([]) });
    await hub.addClient(c.stream);
    const settle = () => new Promise<void>((r) => setImmediate(r));
    mock.timers.tick(14999);
    await settle();
    assert.equal(c.parser.comments.length, 0, 'no ping before 15000 ms');
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(c.parser.comments.map((x) => x.text), [': ping'], 'one ping at 15000 ms');
  } finally {
    hub?.close();
    c.stream.destroy();
    mock.timers.reset();
  }
});

const RUNNING = 'story S1: status=running step=code title=First story blockers= attempts=1';
const STUCK = 'story S1: status=stuck step=code title=First story blockers= attempts=3';

// A second Feature F2 in the same project (the helpers write F1 only).
function f2State(stories: readonly string[], extraHeader = ''): string {
  return featureState(stories, extraHeader).replace(/F1/g, 'F2');
}
function addFeature2(folder: string, stories: readonly string[]): string {
  const file = path.join(folder, 'tasks', 'features', 'F2', 'feature-state.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, f2State(stories));
  return file;
}

type BoardData = { columns: Record<string, { fid: string }[]> };

test('a client that connects after a flush is not sent a card it was already greeted with (AC5)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const file2 = addFeature2(folder, [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 20 });
  const c = client();
  try {
    // A change for card A is flushed while nobody is connected.
    fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
    // Timing is the criterion: the debounce (20 ms) plus the board build must pass before the client connects.
    await new Promise((r) => setTimeout(r, 400));
    await hub.addClient(c.stream);
    const greeting = c.parser.frames[0]?.data as BoardData;
    assert.ok(greeting.columns['running']?.some((card) => card.fid === 'F1'), 'the greeting already holds card A running');

    // A no-op edit to card B (an unrelated header line) sends nothing.
    fs.writeFileSync(file2, f2State([PENDING_S1], 'note: unrelated'));
    hub.notify({ project: 'proj', relPath: 'tasks/features/F2/feature-state.md' });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(featureFrames(c.parser).length, 0, 'a no-op edit to card B sends nothing');

    // The hub is live: a real change to B is sent.
    fs.writeFileSync(file2, f2State([STUCK]));
    hub.notify({ project: 'proj', relPath: 'tasks/features/F2/feature-state.md' });
    const frame = await waitFor(() => featureFrames(c.parser)[0], 1000, 'the event for the real change to B');
    assert.equal((frame.data as { fid: string }).fid, 'F2');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('a client that connects while a flush is in flight still ends with the latest card (AC5)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const real = boardOf([{ id: 'proj', path: folder }]);
  let calls = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  // The first board() call (the client's greeting) takes its snapshot and then waits for the gate; later calls are immediate.
  const board = async () => {
    calls += 1;
    const mine = calls;
    const snapshot = await real();
    if (mine === 1) await gate;
    return snapshot;
  };
  const hub = createEventHub({ board, debounceMs: 20 });
  const c = client();
  try {
    const joining = hub.addClient(c.stream);
    await waitFor(() => (calls >= 1 ? true : undefined), 1000, 'the greeting board build to start');
    await new Promise((r) => setTimeout(r, 50));
    // While the greeting waits, the card changes on disk and its flush runs and completes.
    fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
    await waitFor(() => (calls >= 2 ? true : undefined), 1000, 'the flush to build its board');
    // Timing is the criterion: the flush must finish (and send to whoever is registered) before the gate opens.
    await new Promise((r) => setTimeout(r, 300));
    release();
    await joining;
    const latest = () => {
      const greeting = c.parser.frames[0]?.data as BoardData;
      const greeted = greeting.columns['running']?.some((card) => card.fid === 'F1') === true;
      const followed = featureFrames(c.parser).some((f) => (f.data as { column: string }).column === 'running');
      return greeted || followed ? true : undefined;
    };
    await waitFor(latest, 1500, 'the client to hold F1 running, in its greeting or as a following event');
  } finally {
    release();
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('continuous writes still give the first event within 1000 ms of the first write (AC5)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]) });
  const c = client();
  try {
    await hub.addClient(c.stream);
    const started = now();
    // Timing is the criterion: a write every 50 ms for 2 s never leaves the default 150 ms debounce quiet.
    for (let i = 0; i < 40; i += 1) {
      fs.writeFileSync(featureStatePath(folder), featureState([i % 2 === 0 ? RUNNING : STUCK]));
      hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
      await new Promise((r) => setTimeout(r, 50));
    }
    const first = featureFrames(c.parser)[0];
    assert.ok(first !== undefined, 'at least one feature event arrived while the writes went on');
    assert.ok(first.at - started <= 1000, `the first event arrived ${first.at - started} ms after the first write, limit 1000`);
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('a client that never drains is dropped and the others keep getting events (AC6)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 10 });
  const good = client();
  // write() returns false after the first chunk and its callback never runs, so the buffer never drains.
  const slow = new Writable({ highWaterMark: 1, write: () => undefined });
  try {
    await hub.addClient(good.stream);
    await hub.addClient(slow);
    assert.equal(hub.clientCount(), 2);
    const states = [RUNNING, STUCK, PENDING_S1];
    let dropped = false;
    for (let i = 0; i < 60 && !dropped; i += 1) {
      const seen = featureFrames(good.parser).length;
      fs.writeFileSync(featureStatePath(folder), featureState([states[i % 3] as string]));
      hub.notify({ project: 'proj', relPath: 'tasks/features/F1/feature-state.md' });
      await waitFor(() => (featureFrames(good.parser).length > seen ? true : undefined), 1000, `event ${i + 1} for the healthy client`);
      dropped = hub.clientCount() === 1;
    }
    assert.equal(hub.clientCount(), 1, 'the client that never drains is dropped after a backlog');
    assert.ok(featureFrames(good.parser).length > 0, 'the healthy client kept getting events');
  } finally {
    hub.close();
    good.stream.destroy();
    slow.destroy();
    cleanup(path.dirname(folder));
  }
});

test('the defaults are named exports: 150 ms debounce and 15000 ms ping (AC6)', () => {
  const named = eventsModule as unknown as Record<string, unknown>;
  assert.equal(named['DEFAULT_DEBOUNCE_MS'], 150);
  assert.equal(named['DEFAULT_PING_MS'], 15000);
});

const CHANGE_F1 = { project: 'proj', relPath: 'tasks/features/F1/feature-state.md' };
const CHANGE_F2 = { project: 'proj', relPath: 'tasks/features/F2/feature-state.md' };
const storyTitled = (title: string, status = 'running') => `story S1: status=${status} step=code title=${title} blockers= attempts=1`;

test('a client that joins while another card is pending does not make X miss that card (AC1, N1)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const file2 = addFeature(folder, 'F2', [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 300 });
  const x = client();
  const y = client();
  try {
    await hub.addClient(x.stream);
    // Card B changes and its debounce (300 ms) is pending; Y joins before it fires.
    fs.writeFileSync(file2, featureState([STUCK]).replace(/F1/g, 'F2'));
    hub.notify(CHANGE_F2);
    await hub.addClient(y.stream);
    const yGreeting = y.parser.frames[0]?.data as BoardData;
    assert.ok(yGreeting.columns['needsYou']?.some((c) => c.fid === 'F2'), 'Y is greeted with B in its new state');
    // Timing is the criterion: B's flush runs about 300 ms after the change.
    const frame = await waitFor(() => featureFrames(x.parser).find((f) => (f.data as { fid: string }).fid === 'F2'), 1500, "X to receive B's event");
    assert.equal((frame.data as { column: string }).column, 'needsYou');
  } finally {
    hub.close();
    x.stream.destroy();
    y.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

// Two limits frame this burst, and CI on Windows broke the old fixed count of 12 writes (its timers round 20 ms up
// to ~31 ms): a gap as wide as the debounce flushes B early, and a burst held past MAX_WAIT_MS is flushed by design.
// So the burst runs by time, long enough to straddle A's flush and short enough to stay under MAX_WAIT_MS.
const BURST_DEBOUNCE_MS = 150;
const BURST_MS = BURST_DEBOUNCE_MS + 60;
const BURST_TRIES = 3;

interface BurstRun {
  readonly stalled: string | null;
  readonly bFrames: readonly { readonly data: unknown; readonly at?: number }[];
  readonly last: string;
  readonly lastWriteAt: number;
}

// One run of the scenario. `stalled` names the reason when the machine broke the burst's own conditions: then two
// B events would be right, so the run says nothing about the code and is tried again.
async function burstRun(): Promise<BurstRun> {
  const folder = tempProject('proj', [PENDING_S1]);
  const file2 = addFeature(folder, 'F2', [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: BURST_DEBOUNCE_MS });
  const c = client();
  try {
    await hub.addClient(c.stream);
    // Card A changes; its flush runs BURST_DEBOUNCE_MS later, in the middle of B's burst below.
    fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    hub.notify(CHANGE_F1);
    const firstWriteAt = now();
    let lastWriteAt = 0;
    let widestGap = 0;
    let last = '';
    for (let i = 0; lastWriteAt - firstWriteAt < BURST_MS; i += 1) {
      last = `T${i}`;
      fs.writeFileSync(file2, featureState([storyTitled(last)]).replace(/F1/g, 'F2'));
      hub.notify(CHANGE_F2);
      const at = now();
      if (lastWriteAt > 0) widestGap = Math.max(widestGap, at - lastWriteAt);
      lastWriteAt = at;
      await new Promise((r) => setTimeout(r, 20));
    }
    const span = lastWriteAt - firstWriteAt;
    const stalled = widestGap >= BURST_DEBOUNCE_MS
      ? `a ${Math.round(widestGap)} ms gap closed B's ${BURST_DEBOUNCE_MS} ms debounce`
      : span + BURST_DEBOUNCE_MS >= eventsModule.MAX_WAIT_MS
        ? `the ${Math.round(span)} ms burst ran into MAX_WAIT_MS`
        : null;
    await waitFor(() => (featureFrames(c.parser).some((f) => (f.data as { fid: string }).fid === 'F2') ? true : undefined), 2000, "B's event");
    // Timing is the criterion: a second B event, if sent, follows within a debounce or two.
    await new Promise((r) => setTimeout(r, 2 * BURST_DEBOUNCE_MS));
    const bFrames = featureFrames(c.parser).filter((f) => (f.data as { fid: string }).fid === 'F2');
    return { stalled, bFrames, last, lastWriteAt };
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
}

test("a burst on card B while card A's flush runs gives one event for B, sent by B's own flush (AC5, N3)", async () => {
  const stalls: string[] = [];
  for (let attempt = 1; attempt <= BURST_TRIES; attempt += 1) {
    const run = await burstRun();
    if (run.stalled !== null) {
      stalls.push(run.stalled);
      continue;
    }
    assert.equal(run.bFrames.length, 1, 'exactly one event for card B');
    assert.ok(JSON.stringify(run.bFrames[0]?.data).includes(run.last), 'it carries the last state of B');
    assert.ok((run.bFrames[0]?.at ?? 0) >= run.lastWriteAt, "it is sent by B's own flush, after the last write, not by A's flush");
    return;
  }
  assert.fail(`the machine never gave a clean burst in ${BURST_TRIES} tries: ${stalls.join('; ')}`);
});

test('a changed tasks/issues card never goes out as a feature frame (AC5, N3)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  fs.mkdirSync(path.join(folder, 'tasks', 'issues'), { recursive: true });
  const issueFile = path.join(folder, 'tasks', 'issues', '7.md');
  fs.writeFileSync(issueFile, issueText('7', 'Old title'));
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 100 });
  const c = client();
  try {
    await hub.addClient(c.stream);
    // Feature F1's flush (due at 100 ms) runs while the issue's own flush (due at 160 ms) is still pending.
    fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    hub.notify(CHANGE_F1);
    await new Promise((r) => setTimeout(r, 60));
    fs.writeFileSync(issueFile, issueText('7', 'New title'));
    hub.notify({ project: 'proj', relPath: 'tasks/issues/7.md' });
    // Timing is the criterion: both flushes (100 ms and 160 ms) and any stray frame are done within 600 ms.
    await new Promise((r) => setTimeout(r, 600));
    const asFeature = featureFrames(c.parser).filter((f) => (f.data as { fid: string }).fid === '7');
    assert.equal(asFeature.length, 0, 'the issue card is never sent as a feature frame');
    assert.equal(c.parser.frames.filter((f) => f.event === 'issue').length, 1, 'exactly one issue event, from the issue\'s own flush');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

// A project of 40 Features whose cards are about 1.5 KB each.
const PAD = 'x'.repeat(1200);
function bigProject(title: (i: number) => string): { folder: string; write: (round: string) => void } {
  const folder = tempProject('proj', [PENDING_S1]);
  const write = (round: string): void => {
    for (let i = 2; i <= 41; i += 1) addFeature(folder, `F${i}`, [storyTitled(`${round}${title(i)}`, 'pending')]);
  };
  write('a');
  return { folder, write };
}
// A writable that takes `ms` to accept each chunk; 16 KB buffer, as a socket's (the stream default differs by Node version).
function drainingEvery(ms: number): Writable {
  return new Writable({ highWaterMark: 16384, write: (_chunk, _enc, cb) => void setTimeout(cb, ms) });
}

test('a client that drains after ~5 ms per write survives a refresh of 40 cards (AC6, N2)', async () => {
  const { folder, write } = bigProject(() => PAD);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 10 });
  const slow = drainingEvery(5);
  try {
    await hub.addClient(slow);
    assert.equal(hub.clientCount(), 1);
    write('b');
    hub.notify({ project: 'proj', relPath: 'tasks/' });
    // Timing is the criterion: 40 frames at 5 ms each drain in about 200 ms; the flush itself takes a moment more.
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(hub.clientCount(), 1, 'the client that drains is not dropped by a 40-card refresh');
    assert.equal(slow.destroyed, false, 'the client was not destroyed');
  } finally {
    hub.close();
    slow.destroy();
    cleanup(path.dirname(folder));
  }
});

test('a greeting over 16 KB to a client that drains within a few seconds is not dropped (AC6, N2)', async () => {
  const { folder } = bigProject(() => PAD);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]) });
  const slow = drainingEvery(1800);
  try {
    await hub.addClient(slow);
    assert.equal(hub.clientCount(), 1);
    // Timing is the criterion: the greeting drains after 1.8 s, longer than the 1 s drain limit and shorter than a few seconds.
    await new Promise((r) => setTimeout(r, 2600));
    assert.equal(hub.clientCount(), 1, 'a slow but draining client keeps its greeting and its place');
    assert.equal(slow.destroyed, false, 'the client was not destroyed');
  } finally {
    hub.close();
    slow.destroy();
    cleanup(path.dirname(folder));
  }
});

function blockedIssue(id: string, title: string, blockedBy: string): string {
  return issueText(id, title).replace('blocked_by: []', `blocked_by: [${blockedBy}]`);
}

test('a Feature that another waits for asks live once it is merged, and the other goes on waiting (AC1, NEW-1)', async () => {
  // F1 is in a PR on a real feature branch; F2 is a tracker item blocked by F1.
  const repo = tempRepoWithBranch({}, false);
  const folder = repo.folder;
  const logFile = path.join(folder, 'tasks', 'features', 'F1', 'progress.log');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(
    featureStatePath(folder),
    featureState([`story S1: status=committed title=First story blockers= commit=${repo.sha} attempts=1`]),
  );
  // No PR yet, so F2 waits without anything being looked up (a lookup's answer is kept for 5 minutes).
  fs.writeFileSync(logFile, '[harness] ts=2026-12-10T10:00:00Z feature=F1 event=run-started phase=coding\n');
  // The project's get-merged-pr.sh, standing in for the code platform: the branch is merged once main holds it.
  const lookup = path.join(folder, '.claude', 'code-platform', 'active', 'get-merged-pr.sh');
  fs.mkdirSync(path.dirname(lookup), { recursive: true });
  const merged = `[{"number":5,"headSha":"${repo.sha}","mergedAt":"2026-12-10T10:01:00Z"}]`;
  fs.writeFileSync(lookup, ['#!/bin/bash', `if git merge-base --is-ancestor ${repo.sha} main; then echo '${merged}'; else echo '[]'; fi`, ''].join('\n'), { mode: 0o755 });
  fs.mkdirSync(path.join(folder, 'tasks', 'issues'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'tasks', 'issues', 'F2.md'), blockedIssue('F2', 'Dependent feature', 'F1'));
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]) });
  const c = client();
  try {
    await hub.addClient(c.stream);
    const greeting = c.parser.frames[0]?.data as { columns: { upNext: { fid: string; status: string }[]; inPr: { fid: string }[] } };
    assert.equal(greeting.columns.upNext.find((card) => card.fid === 'F2')?.status, 'Starts after Live feature is merged');
    assert.equal(greeting.columns.inPr.length, 0, 'F1 has no PR yet');

    // F1's branch is merged into main, then F1's own files change (the run records its PR and the end).
    git(folder, ['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature/work']);
    fs.appendFileSync(logFile, '[harness] ts=2026-12-10T10:01:00Z feature=F1 event=pr-opened phase=shipping detail="PR #5"\n');
    fs.appendFileSync(logFile, '[harness] ts=2026-12-10T10:01:00Z feature=F1 event=run-finished phase=shipping\n');
    hub.notify({ project: 'proj', relPath: 'tasks/features/F1/progress.log' });
    // This event waits for the project's lookup script (bash and git), which a busy machine can slow past
    // 1000 ms; the 1000 ms limit itself is checked by the AC5 tests in this file, which start no program.
    type Shown = { fid?: string; status?: string; need?: { kind?: string } | null };
    const asks = await waitFor(
      () => c.parser.frames.map((f) => (f.data as { card?: Shown }).card).find((card) => card?.fid === 'F1' && card.need?.kind === 'finished'),
      5000,
      'an event for F1 that asks if it is finished',
    );
    assert.equal(asks.fid, 'F1');
    const now = await boardOf([{ id: 'proj', path: folder }])();
    assert.match(now.columns.upNext.find((card) => card.fid === 'F2')?.status ?? '', /^Starts after Live feature is /, 'F2 goes on waiting');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('the project refresh sends a tracker-only Feature as an issue event and a folder Feature as a feature event (AC2)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 20 });
  const c = client();
  try {
    await hub.addClient(c.stream);
    // While connected: F1 changes, and a tracker-only Feature item 7 appears (type Feature, no tasks/features/7/ folder).
    fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    fs.mkdirSync(path.join(folder, 'tasks', 'issues'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'tasks', 'issues', '7.md'), issueText('7', 'Tracker only'));
    hub.notify({ project: 'proj', relPath: 'tasks/' });
    await waitFor(() => featureFrames(c.parser).find((f) => (f.data as { fid: string }).fid === 'F1'), 1000, 'the feature event for F1');
    await new Promise((r) => setTimeout(r, 300));
    const issue = c.parser.frames.find((f) => f.event === 'issue');
    assert.ok(issue, 'the tracker-only card is sent as an issue event');
    const data = issue.data as { project: string; id: string; card: { fid: string } };
    assert.equal(data.project, 'proj');
    assert.equal(data.id, '7');
    assert.equal(data.card.fid, '7');
    assert.equal(featureFrames(c.parser).some((f) => (f.data as { fid: string }).fid === '7'), false, 'a tracker-only card is never a feature event');
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});

test('refreshes of several projects at once are one board build, and no change is dropped (AC5)', async () => {
  const folders = ['one', 'two', 'three'].map((id) => ({ id, path: tempProject(id, [PENDING_S1]) }));
  let builds = 0;
  const build = boardOf(folders);
  const hub = createEventHub({ board: () => { builds += 1; return build(); }, debounceMs: 20 });
  const c = client();
  try {
    await hub.addClient(c.stream);
    for (const { path: folder } of folders) fs.writeFileSync(featureStatePath(folder), featureState([RUNNING]));
    builds = 0;
    for (const { id } of folders) hub.notify({ project: id, relPath: 'tasks/' });
    await waitFor(() => (featureFrames(c.parser).length === 3 ? true : undefined), 2000, 'a feature event per project');
    // Timing is the criterion: a further build would start within a debounce or two.
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(featureFrames(c.parser).map((f) => (f.data as { project: string }).project).sort(), ['one', 'three', 'two']);
    assert.equal(builds, 1);
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(...folders.map((f) => path.dirname(f.path)));
  }
});

test('a project refresh sends a detail event only for the Feature whose file changed (AC3)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  addFeature(folder, 'F2', [PENDING_S1]);
  const inFeature = (fid: string, name: string) => path.join(folder, 'tasks', 'features', fid, name);
  const hub = createEventHub({ board: boardOf([{ id: 'proj', path: folder }]), debounceMs: 20 });
  const c = client();
  const details = () => c.parser.frames.filter((f) => f.event === 'detail').map((f) => f.data);
  // What the watcher sends after it recovers or catches up: it names no file and no Feature.
  const refresh = () => hub.notify({ project: 'proj', relPath: 'tasks/' });
  // Timing is the criterion: an event of this refresh would be here by now.
  const quiet = () => new Promise<void>((r) => setTimeout(r, 600));
  try {
    await hub.addClient(c.stream);

    fs.writeFileSync(inFeature('F1', 'plan.md'), '# Plan\n\nA new line.\n');
    // The other Feature's heartbeat is written too, and counts for nothing.
    fs.writeFileSync(inFeature('F2', 'heartbeat'), 'beat\n');
    refresh();
    await waitFor(() => details()[0], 1000, 'the detail event after the refresh');
    await quiet();
    assert.deepEqual(details(), [{ project: 'proj', fid: 'F1' }]);

    refresh();
    await quiet();
    assert.deepEqual(details(), [{ project: 'proj', fid: 'F1' }], 'nothing changed since, so nothing more is sent');

    // The next refresh still finds the next change.
    fs.writeFileSync(inFeature('F2', 'plan.md'), '# Another plan\n');
    refresh();
    await waitFor(() => details()[1], 1000, 'the detail event for the second Feature');
    await quiet();
    assert.deepEqual(details(), [{ project: 'proj', fid: 'F1' }, { project: 'proj', fid: 'F2' }]);
  } finally {
    hub.close();
    c.stream.destroy();
    cleanup(path.dirname(folder));
  }
});
