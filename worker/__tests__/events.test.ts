import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Board } from '../lib/board-types.js';
import { createLook, nextWait } from '../lib/events-run.js';
import { startServer } from '../lib/server.js';
import { spawnWorker, postJson, request, tempHome, cleanup, useToken, git } from './helpers.js';
import { cardSaying, queue } from './queue-helpers.js';
import { runProject, startRig } from './run-helpers.js';
import { emit, INIT, MODEL, result, said, sessionState, STAY } from './turn-helpers.js';
import { getDetail } from './detail-helpers.js';
import { openEvents, waitFor, now, addFeature, featureState, featureStatePath, tempProject, writeProjectsFile, PENDING_S1 } from './sse.js';
import type { SseClient, SseFrame } from './sse.js';

const WITHIN_MS = 1000;

interface FeatureData {
  readonly project: string;
  readonly fid: string;
  readonly column: string;
  readonly card: { readonly title: string; readonly stale: boolean; readonly status: string; readonly stories: readonly { sid: string; bar: string }[] };
}

interface IssueData {
  readonly project: string;
  readonly id: string;
  readonly card: { readonly title: string; readonly fid: string };
}

interface BoardData {
  readonly columns: Record<string, readonly { fid: string; stale: boolean }[]>;
}

// Lets the watcher's own refresh (250 ms after a watcher is armed) pass, so that only a file event can bring a later write.
const refreshPassed = () => new Promise<void>((r) => setTimeout(r, 600));

// Waits for the stream's headers and its `board` greeting; the greeting is never the change under test.
async function connect(worker: { readonly port: number }): Promise<SseClient> {
  const client = await openEvents(worker.port);
  assert.equal(client.status, 200, 'GET /api/events must answer 200');
  assert.match(client.contentType, /^text\/event-stream/);
  assert.match(client.cacheControl, /no-cache/);
  await waitFor(() => client.parser.frames.find((f) => f.event === 'board'), 3000, 'the board greeting');
  assert.equal(client.parser.frames[0]?.event, 'board', 'the first frame must be the board greeting');
  return client;
}

// A server with none of the watcher's refreshes, so that only what the OS watch reports can stream.
async function watchingServer(home: string) {
  const server = await startServer({ home, port: 0, timings: { catchUpMs: [] } });
  useToken(server.port, home);
  return server;
}

// Timing is the criterion: the OS watch needs a moment to be live, and with no refresh a write before that is lost.
const ARM_MS = 300;
const armed = () => new Promise<void>((r) => setTimeout(r, ARM_MS));

function frameOf<T>(client: SseClient, event: string, match: (data: T) => boolean, after: number, ms = WITHIN_MS): Promise<SseFrame> {
  return waitFor(
    () => client.parser.frames.find((f) => f.event === event && f.at >= after && match(f.data as T)),
    ms,
    `an "event: ${event}" frame`,
  );
}

function issueText(title: string): string {
  return ['---', 'id: 7', `title: ${title}`, 'state: open', 'labels: []', 'type: Feature', 'parent: null', 'assignee: null', 'blocked_by: []', 'created: 2026-12-01T09:00:00Z', 'closed: null', 'close_reason: null', '---', '', 'Body of 7.', ''].join('\n');
}

test('feature-state.md edit streams a feature event within 1 s (AC1)', async () => {
  const home = tempHome();
  const folder = tempProject('proj', ['story S1: status=pending title=First story blockers= attempts=0']);
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const worker = await watchingServer(home);
  let client: SseClient | undefined;
  try {
    client = await connect(worker);
    await armed();
    const greeting = client.parser.frames[0]?.data as BoardData;
    assert.ok(greeting.columns['upNext']?.some((c) => c.fid === 'F1'), 'the greeting holds F1 in Up next before the edit');
    await refreshPassed();
    // The timer starts at the write, on disk, before the worker can have seen it.
    const started = now();
    fs.writeFileSync(featureStatePath(folder), featureState(['story S1: status=running step=code title=First story blockers= attempts=1']));
    const frame = await frameOf<FeatureData>(client, 'feature', (d) => d.fid === 'F1' && d.column === 'running', started);
    const delay = frame.at - started;
    console.log(`AC1 feature event arrived ${delay.toFixed(0)} ms after the write`);
    const data = frame.data as FeatureData;
    assert.equal(data.project, 'proj');
    assert.equal(data.fid, 'F1');
    assert.equal(data.column, 'running');
    assert.ok(delay <= WITHIN_MS, `the event arrived ${delay} ms after the write, limit ${WITHIN_MS}`);
    assert.equal(
      client.parser.frames.filter((f) => f.event === 'feature' && f.at < started).length,
      0,
      'no feature frame arrived before the write',
    );
  } finally {
    client?.close();
    await worker.close();
    cleanup(home, path.dirname(folder));
  }
});

test('a tasks/issues edit streams an issue event (AC2)', async () => {
  const home = tempHome();
  const folder = tempProject('proj', ['story S1: status=pending title=First story blockers= attempts=0']);
  fs.mkdirSync(path.join(folder, 'tasks', 'issues'), { recursive: true });
  const issueFile = path.join(folder, 'tasks', 'issues', '7.md');
  fs.writeFileSync(issueFile, issueText('Old title'));
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const worker = await watchingServer(home);
  let client: SseClient | undefined;
  try {
    client = await connect(worker);
    await armed();
    await refreshPassed();
    const started = now();
    fs.writeFileSync(issueFile, issueText('New title'));
    const frame = await frameOf<IssueData>(client, 'issue', (d) => d.id === '7' && d.card.title === 'New title', started);
    const data = frame.data as IssueData;
    assert.equal(data.project, 'proj');
    assert.equal(data.id, '7');
    assert.equal(data.card.title, 'New title');
    assert.ok(frame.at - started <= WITHIN_MS, `the issue event arrived ${frame.at - started} ms after the write`);
    assert.ok(!client.parser.frames.some((f) => f.event === 'feature' && f.at >= started), 'an issue edit is not a feature event');
  } finally {
    client?.close();
    await worker.close();
    cleanup(home, path.dirname(folder));
  }
});

test("a story's phase.md change streams its Feature (AC3)", async () => {
  const home = tempHome();
  // S1 is already running in feature-state.md, with no phase marker and no log: the card is stale until a marker is fresh.
  const folder = tempProject('proj', ['story S1: status=running step=code title=First story blockers= attempts=1']);
  fs.mkdirSync(path.join(folder, 'tasks', 'stories', 'S1'), { recursive: true });
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const worker = await watchingServer(home);
  let client: SseClient | undefined;
  try {
    client = await connect(worker);
    await armed();
    const greeting = client.parser.frames[0]?.data as BoardData;
    assert.equal(greeting.columns['running']?.find((c) => c.fid === 'F1')?.stale, true, 'before the marker the card is stale');
    await refreshPassed();
    const started = now();
    // feature-state.md is not touched: only the story's marker changes.
    const updated = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    fs.writeFileSync(
      path.join(folder, 'tasks', 'stories', 'S1', 'phase.md'),
      ['schemaVersion: 1', 'phase: coding', 'role: builder', `updated: ${updated}`, 'skill: implement', 'detail: Phase 2 - story-builder, code', 'feature: F1', 'story: S1', ''].join('\n'),
    );
    const frame = await frameOf<FeatureData>(client, 'feature', (d) => d.fid === 'F1' && d.card.stale === false, started);
    const data = frame.data as FeatureData;
    assert.equal(data.fid, 'F1');
    assert.equal(data.card.stale, false);
    assert.equal(data.card.stories.find((s) => s.sid === 'S1')?.bar, 'inProgress');
    assert.ok(frame.at - started <= WITHIN_MS, `the feature event arrived ${frame.at - started} ms after the write`);
  } finally {
    client?.close();
    await worker.close();
    cleanup(home, path.dirname(folder));
  }
});

test('a change the OS watch never reports still streams, after a project is added (AC4)', async () => {
  const home = tempHome();
  const folder = tempProject('proj', ['story S1: status=pending title=First story blockers= attempts=0']);
  writeProjectsFile(home, []);
  const silent = Object.assign(new EventEmitter(), { close: () => undefined }) as unknown as fs.FSWatcher;
  const spy = mock.method(fs, 'watch', () => silent);
  const server = await startServer({ home, port: 0 });
  useToken(server.port, home);
  let client: SseClient | undefined;
  try {
    client = await openEvents(server.port);
    await waitFor(() => client?.parser.frames.find((f) => f.event === 'board'), 3000, 'the board greeting');
    assert.equal((await postJson(server.port, '/api/projects', { path: folder })).status, 201);
    const started = now();
    fs.writeFileSync(featureStatePath(folder), featureState(['story S1: status=running step=code title=First story blockers= attempts=1']));
    assert.ok(spy.mock.callCount() > 0, 'companion: the silent watch is the one in use');
    await frameOf<FeatureData>(client, 'feature', (d) => d.fid === 'F1' && d.column === 'running', started, 3000);
  } finally {
    client?.close();
    spy.mock.restore();
    await server.close();
    cleanup(home, path.dirname(folder));
  }
});

test('a project added is watched at once and a removed one is not (AC4)', async () => {
  const home = tempHome();
  const first = tempProject('proja', ['story S1: status=pending title=First story blockers= attempts=0']);
  const second = tempProject('projb', ['story S1: status=pending title=First story blockers= attempts=0']);
  writeProjectsFile(home, [{ id: 'proja', path: first }]);
  const worker = await spawnWorker({ home });
  let client: SseClient | undefined;
  try {
    client = await connect(worker);
    const added = await postJson(worker.port, '/api/projects', { path: second });
    assert.equal(added.status, 201);
    const id = (added.json as { id: string }).id;
    assert.equal(id, 'projb');
    // Edited straight after the reply: the watcher must already be in place.
    let started = now();
    fs.writeFileSync(featureStatePath(second), featureState(['story S1: status=running step=code title=First story blockers= attempts=1']));
    // 2000 ms, not WITHIN_MS: the watcher is armed in the POST handler before the 201 and the first event needs no baseline
    // (a card absent from it is owed), so the wait is the 150 ms debounce plus one board build, and 250 ms more when the
    // file event is lost and the watcher's own refresh brings the change; one full-suite run measured 1130 ms, which is
    // load. Criterion 19.3 says "at once"; the 1 s limits of 19.1, 19.2 and 19.4 stay as they are.
    const ADD_WITHIN_MS = 2000;
    const frame = await frameOf<FeatureData>(client, 'feature', (d) => d.project === id && d.column === 'running', started, ADD_WITHIN_MS);
    assert.ok(frame.at - started <= ADD_WITHIN_MS, `the added project's event arrived ${frame.at - started} ms after the write`);

    // The refresh can bring that first write by itself. A second one, made after it, needs the added project's watcher.
    await refreshPassed();
    started = now();
    fs.writeFileSync(featureStatePath(second), featureState(['story S1: status=running step=code title=First story blockers= attempts=1']).replace('Live feature', 'Second title'));
    const next = await frameOf<FeatureData>(client, 'feature', (d) => d.project === id && d.card.title === 'Second title', started);
    assert.ok(next.at - started <= WITHIN_MS, `the second event arrived ${next.at - started} ms after the write`);

    const removed = await request(worker.port, 'DELETE', `/api/projects/${id}`);
    assert.equal(removed.status, 204);
    started = now();
    fs.writeFileSync(featureStatePath(second), featureState(['story S1: status=stuck step=code title=First story blockers= attempts=3']));
    // The still-watched project is edited too: its event proves the stream was alive while the removed one stayed silent.
    fs.writeFileSync(featureStatePath(first), featureState(['story S1: status=running step=code title=First story blockers= attempts=1']));
    await frameOf<FeatureData>(client, 'feature', (d) => d.project === 'proja' && d.column === 'running', started, 3000);
    // Timing is the criterion: a removed project's late event would show within this window.
    await new Promise((r) => setTimeout(r, Math.max(0, 2000 - (now() - started))));
    const late = client.parser.frames.filter((f) => f.event !== 'board' && f.at >= started && (f.data as { project?: string }).project === id);
    assert.equal(late.length, 0, 'a removed project must stream nothing for 2 s');
  } finally {
    client?.close();
    await worker.stop();
    cleanup(home, path.dirname(first), path.dirname(second));
  }
});

test('removing a project closes its watcher, not only its events (AC4)', async () => {
  const home = tempHome();
  const keep = tempProject('proja', ['story S1: status=pending title=First story blockers= attempts=0']);
  const gone = tempProject('projb', ['story S1: status=pending title=First story blockers= attempts=0']);
  writeProjectsFile(home, [{ id: 'proja', path: keep }, { id: 'projb', path: gone }]);
  // The real fs.watch, wrapped so each watcher's folder and close are seen: a watcher left open after DELETE is invisible
  // to the stream (the board no longer lists the project), so the close itself is what is checked.
  const realWatch = fs.watch;
  const open = new Set<string>();
  const spy = mock.method(fs, 'watch', ((target: fs.PathLike, ...rest: unknown[]) => {
    const watcher = (realWatch as (...a: unknown[]) => fs.FSWatcher)(target, ...rest);
    const folder = String(target);
    open.add(folder);
    const close = watcher.close.bind(watcher);
    watcher.close = () => {
      open.delete(folder);
      close();
    };
    return watcher;
  }) as unknown as typeof fs.watch);
  const server = await startServer({ home, port: 0 });
  useToken(server.port, home);
  try {
    const goneTasks = path.join(gone, 'tasks');
    assert.ok(open.has(goneTasks), 'the project is watched before it is removed');
    const removed = await request(server.port, 'DELETE', '/api/projects/projb');
    assert.equal(removed.status, 204);
    assert.equal(open.has(goneTasks), false, 'the removed project\'s watcher must be closed');
    assert.ok(open.has(path.join(keep, 'tasks')), 'the other project is still watched');
  } finally {
    await server.close();
    spy.mock.restore();
    cleanup(home, path.dirname(keep), path.dirname(gone));
  }
});

// A home with one plain project "proj" holding F1 and F2, both pending, and a server with none of the watcher's
// refreshes, connected and watching.
async function detailWorld(run: (world: { folder: string; client: SseClient; port: number }) => Promise<void>): Promise<void> {
  const home = tempHome();
  const folder = tempProject('proj', [PENDING_S1]);
  addFeature(folder, 'F2', ['story S2: status=pending title=Second story blockers= attempts=0']);
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const server = await watchingServer(home);
  let client: SseClient | undefined;
  try {
    client = await connect(server);
    await armed();
    await run({ folder, client, port: server.port });
  } finally {
    client?.close();
    await server.close();
    cleanup(home, path.dirname(folder));
  }
}

const inFeature = (folder: string, ...parts: string[]) => path.join(folder, 'tasks', 'features', 'F1', ...parts);
const framesSince = (client: SseClient, since: number, event: string) =>
  client.parser.frames.filter((f) => f.event === event && f.at >= since);

function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

test('a changed plan sends a detail event (AC3)', async () => {
  await detailWorld(async ({ folder, client }) => {
    const started = now();
    put(inFeature(folder, 'plan.md'), '# Plan\n\nA new line.\n');
    const frame = await frameOf<unknown>(client, 'detail', () => true, started);
    console.log(`AC3 detail event arrived ${(frame.at - started).toFixed(0)} ms after the write`);
    assert.deepEqual(frame.data, { project: 'proj', fid: 'F1' });
    assert.ok(frame.at - started <= WITHIN_MS, `the detail event arrived ${frame.at - started} ms after the write`);
    // Timing is the criterion: a card event, had the edit changed the card, would be here by now.
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(framesSince(client, started, 'feature').length, 0, 'the card stayed the same');
    assert.equal(framesSince(client, started, 'board').length, 0, 'and so did the board');
  });
});

const DETAIL_FILES: readonly (readonly [string, readonly string[], string])[] = [
  ['claim.md', ['features', 'F1', 'claim.md'], 'claimed: 2026-12-01T09:00:00Z\n'],
  ['progress.log', ['features', 'F1', 'progress.log'], '[harness] ts=2026-12-01T09:00:00Z feature=F1 event=step detail="sample"\n'],
  ['review/status.log', ['features', 'F1', 'review', 'status.log'], 'check=security findings=0 result=clean\n'],
  ['feature-state.md', ['features', 'F1', 'feature-state.md'], featureState([PENDING_S1], 'note: unrelated')],
  ["a story's phase.md", ['stories', 'S1', 'phase.md'], 'schemaVersion: 1\nphase: coding\nrole: builder\nupdated: 2026-12-01T09:00:00Z\n'],
];

for (const [name, parts, text] of DETAIL_FILES) {
  test(`a change to ${name} sends a detail event for its Feature only (AC3)`, async () => {
    await detailWorld(async ({ folder, client }) => {
      const started = now();
      put(path.join(folder, 'tasks', ...parts), text);
      const frame = await frameOf<unknown>(client, 'detail', () => true, started);
      assert.deepEqual(frame.data, { project: 'proj', fid: 'F1' });
      assert.ok(frame.at - started <= WITHIN_MS, `the detail event arrived ${frame.at - started} ms after the write`);
      // Timing is the criterion: a second Feature's event would be here by now.
      await new Promise((r) => setTimeout(r, 600));
      assert.deepEqual(framesSince(client, started, 'detail').filter((f) => (f.data as { fid: string }).fid !== 'F1'), []);
    });
  });
}

test('a heartbeat write sends nothing (AC3)', async () => {
  await detailWorld(async ({ folder, client }) => {
    const started = now();
    for (let i = 0; i < 5; i += 1) {
      put(inFeature(folder, 'heartbeat'), `${i}\n`);
      // Timing is the criterion: the writes are apart, as a heartbeat's are, each past the debounce.
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(client.parser.frames.filter((f) => f.at >= started).map((f) => f.event), []);
    // The stream was alive all along.
    const then = now();
    put(inFeature(folder, 'plan.md'), '# Plan\n');
    await frameOf<unknown>(client, 'detail', () => true, then);
    assert.equal(framesSince(client, started, 'detail').length, 1);
  });
});

test('many steps send few detail events (AC5)', async () => {
  await detailWorld(async ({ folder, client }) => {
    const steps = inFeature(folder, 'steps.jsonl');
    const started = now();
    // Timing is the criterion: a busy run writes many steps a second, here for three seconds.
    for (let n = 1; n <= 30; n += 1) {
      fs.appendFileSync(steps, `${JSON.stringify({ v: 1, n, ts: new Date().toISOString(), agent: 'orchestrator', kind: 'tool' })}\n`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const lastWrite = now() - 100;
    // Long enough for what is still owed to be sent.
    await new Promise((r) => setTimeout(r, 3000));
    const details = framesSince(client, started, 'detail');
    assert.ok(details.length >= 2 && details.length <= 3, `2 or 3 detail events for 30 steps, got ${details.length}`);
    for (const frame of details) assert.deepEqual(frame.data, { project: 'proj', fid: 'F1' });
    assert.ok(details[0]!.at - started <= 2500, `the first came ${details[0]!.at - started} ms after the first step`);
    assert.ok(details.at(-1)!.at > lastWrite, 'the last step is told of');
    assert.ok(details.at(-1)!.at - lastWrite <= 2500, `the last came ${details.at(-1)!.at - lastWrite} ms after the last step`);
    for (let i = 1; i < details.length; i += 1) {
      assert.ok(details[i]!.at - details[i - 1]!.at >= 1800, `two detail events ${details[i]!.at - details[i - 1]!.at} ms apart`);
    }
  });
});

test('a commit that writes nothing under tasks/ sends a detail event within about two seconds (AC5)', async () => {
  const home = tempHome();
  const folder = tempProject('proj', ['story S1: status=running step=code title=First story blockers= attempts=1']);
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, '.gitignore'), 'tasks/\n');
  git(folder, ['add', '.gitignore']);
  git(folder, ['commit', '-q', '-m', 'base']);
  git(folder, ['checkout', '-q', '-b', 'feature/F1-live']);
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const server = await watchingServer(home);
  let client: SseClient | undefined;
  try {
    client = await connect(server);
    await armed();
    await refreshPassed();
    const started = now();
    fs.writeFileSync(path.join(folder, 'work.txt'), 'work\n');
    git(folder, ['add', 'work.txt']);
    git(folder, ['commit', '-q', '-m', 'work']);
    const frame = await frameOf<unknown>(client, 'detail', () => true, started, 2500);
    assert.deepEqual(frame.data, { project: 'proj', fid: 'F1' });
  } finally {
    client?.close();
    await server.close();
    cleanup(home, path.dirname(folder));
  }
});

test('a change of context used alone sends a detail event (AC5)', async () => {
  const windows = { [MODEL]: { contextWindow: 200000 } };
  const usage = (tokens: number) => ({
    input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1,
  });
  // A count with no words and no tool is no step, and the turn ends with the same words: only the count differs.
  const count = (tokens: number) => {
    const line = said('', usage(tokens));
    return { ...line, message: { ...line.message, content: [] } };
  };
  const script = [
    { claim: true },
    ...emit(sessionState('running'), INIT, said('Which way?', usage(40000)), result('Which way?', windows), sessionState('idle')),
    { gate: 'more' },
    ...emit(sessionState('running'), count(78000), result('Which way?', windows), sessionState('idle')),
    STAY,
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: runProject('proj') } });
  let client: SseClient | undefined;
  try {
    await queue(rig, 'proj', 'F1');
    await cardSaying(rig.worker.port, 'proj', 'F1', 'Waiting on you');
    client = await connect(rig.worker);
    // Timing is the criterion: what the run has written so far is told of by now.
    await new Promise((r) => setTimeout(r, 3000));
    assert.deepEqual((await getDetail(rig.worker)).contextUsed, { percent: 20, tokens: 40000, window: 200000 });
    const started = now();
    rig.stub.signal('more');
    await frameOf<unknown>(client, 'detail', () => true, started, 2500);
    assert.deepEqual((await getDetail(rig.worker)).contextUsed, { percent: 39, tokens: 78000, window: 200000 });
  } finally {
    client?.close();
    await rig.dispose();
  }
});

test('a removed Feature folder and a removed project send the board again at once (AC4)', async () => {
  const home = tempHome();
  const first = tempProject('proja', [PENDING_S1]);
  addFeature(first, 'F2', ['story S2: status=pending title=Second story blockers= attempts=0']);
  const second = tempProject('projb', [PENDING_S1]);
  writeProjectsFile(home, [{ id: 'proja', path: first }, { id: 'projb', path: second }]);
  const server = await watchingServer(home);
  let client: SseClient | undefined;
  type Sent = { projects: { id: string }[]; columns: { upNext: { project: string; fid: string }[] } };
  const cards = (d: Sent) => d.columns.upNext.map((c) => `${c.project}/${c.fid}`).sort();
  try {
    client = await connect(server);
    await armed();
    assert.deepEqual(cards(client.parser.frames[0]?.data as Sent), ['proja/F1', 'proja/F2', 'projb/F1']);
    let started = now();
    fs.rmSync(path.join(first, 'tasks', 'features', 'F2'), { recursive: true });
    const gone = await frameOf<Sent>(client, 'board', (d) => !cards(d).includes('proja/F2'), started, 3000);
    assert.deepEqual(cards(gone.data as Sent), ['proja/F1', 'projb/F1']);

    started = now();
    assert.equal((await request(server.port, 'DELETE', '/api/projects/projb')).status, 204);
    const without = await frameOf<Sent>(client, 'board', (d) => !d.projects.some((p) => p.id === 'projb'), started, 3000);
    assert.deepEqual(cards(without.data as Sent), ['proja/F1']);
  } finally {
    client?.close();
    await server.close();
    cleanup(home, path.dirname(first), path.dirname(second));
  }
});

test('a new need streams a need event beside its card event, also for a Feature that is new (AC1)', async () => {
  await detailWorld(async ({ folder, client }) => {
    const started = now();
    addFeature(folder, 'F3', ['story S3: status=stuck step=code title=Third story blockers= attempts=3']);
    await frameOf<FeatureData>(client, 'feature', (d) => d.fid === 'F3' && d.column === 'needsYou', started, 3000);
    const frame = await frameOf<{ fid: string; kind: string }>(client, 'need', () => true, started, 3000);
    assert.equal(frame.data !== null && (frame.data as { fid: string }).fid, 'F3');
    assert.equal((frame.data as { kind: string }).kind, 'stuck');
  });
});

// fs.watch, wrapped so that from `deafen()` on no file event is delivered: the loss a change made just after a watcher
// is armed or closed can meet on macOS, made certain. Only what the watcher sends itself can then reach the stream.
function lossyWatch() {
  const realWatch = fs.watch;
  let deaf = false;
  const spy = mock.method(fs, 'watch', ((target: fs.PathLike, opts: fs.WatchOptions, listener: (event: string, filename: string) => void) =>
    realWatch(target, opts, (event, filename) => {
      if (!deaf) listener(event, String(filename));
    })) as unknown as typeof fs.watch);
  return { deafen: () => { deaf = true; }, restore: () => spy.mock.restore() };
}

const oneStory = (status: string) => [`story S1: status=${status} step=code title=First story blockers= attempts=1`];

// Every frame after the greeting that is about a card of `project`.
const cardFrames = (client: SseClient, project?: string) =>
  client.parser.frames.filter((f) => f.event !== 'board' && (project === undefined || (f.data as { project?: string }).project === project));

test('changes lost just after a project is added still reach the stream, for it and for one already watched (AC4)', async () => {
  const home = tempHome();
  const first = tempProject('proja', oneStory('pending'));
  const second = tempProject('projb', oneStory('pending'));
  writeProjectsFile(home, [{ id: 'proja', path: first }]);
  const lossy = lossyWatch();
  const server = await startServer({ home, port: 0 });
  useToken(server.port, home);
  let client: SseClient | undefined;
  try {
    client = await openEvents(server.port);
    const open = client;
    await waitFor(() => open.parser.frames[0], 3000, 'the board greeting');
    lossy.deafen();
    const added = await postJson(server.port, '/api/projects', { path: second });
    assert.equal(added.status, 201);
    const started = now();
    fs.writeFileSync(featureStatePath(first), featureState(oneStory('running')));
    fs.writeFileSync(featureStatePath(second), featureState(oneStory('running')));
    await frameOf<FeatureData>(open, 'feature', (d) => d.project === 'proja' && d.column === 'running', started, 3000);
    await frameOf<FeatureData>(open, 'feature', (d) => d.project === 'projb' && d.column === 'running', started, 3000);
  } finally {
    client?.close();
    await server.close();
    lossy.restore();
    cleanup(home, path.dirname(first), path.dirname(second));
  }
});

test('the refresh after a removal sends nothing unchanged, the lost change, and nothing for the removed project (AC4)', async () => {
  const home = tempHome();
  const folders = ['proja', 'projb', 'projc'].map((id) => ({ id, path: tempProject(id, oneStory('pending')) }));
  const [kept, , last] = folders as unknown as [{ path: string }, { path: string }, { path: string }];
  writeProjectsFile(home, folders);
  const lossy = lossyWatch();
  const server = await startServer({ home, port: 0 });
  useToken(server.port, home);
  let client: SseClient | undefined;
  try {
    client = await openEvents(server.port);
    const open = client;
    await waitFor(() => open.parser.frames[0], 3000, 'the board greeting');
    lossy.deafen();
    assert.equal((await request(server.port, 'DELETE', '/api/projects/projb')).status, 204);
    // Timing is the criterion: an absence needs a window, past the refresh and the hub's debounce.
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual(cardFrames(open), [], 'a refresh with nothing changed sends no event');

    const started = now();
    fs.writeFileSync(featureStatePath(kept.path), featureState(oneStory('running')));
    fs.writeFileSync(featureStatePath(last.path), featureState(oneStory('running')));
    assert.equal((await request(server.port, 'DELETE', '/api/projects/projc')).status, 204);
    await frameOf<FeatureData>(open, 'feature', (d) => d.project === 'proja' && d.column === 'running', started, 3000);
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(cardFrames(open, 'projc'), [], 'nothing for the removed project');
  } finally {
    client?.close();
    await server.close();
    lossy.restore();
    cleanup(home, ...folders.map((f) => path.dirname(f.path)));
  }
});

test('a sub-agent that starts its first command sends a detail event (AC1, AC5)', async () => {
  const sub = { parent_tool_use_id: 'toolu_agent', subagent_type: 'story-builder', agent_id: 'agent-1' };
  const script = [
    { claim: true }, ...emit(INIT, sessionState('running')), { gate: 'start' },
    ...emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo one' } }] }, ...sub }),
    STAY,
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: runProject('proj') } });
  const client = await connect(rig.worker);
  try {
    await queue(rig, 'proj', 'F1');
    await cardSaying(rig.worker.port, 'proj', 'F1', /^Starting/);
    // Timing is the criterion: the start's own events are sent first.
    await new Promise((r) => setTimeout(r, 2600));
    const started = now();
    rig.stub.signal('start');
    await frameOf<unknown>(client, 'detail', () => true, started, 2500);
  } finally {
    client.close();
    await rig.dispose();
  }
});

test('after a slow look the next one waits ten times as long (AC5)', () => {
  assert.deepEqual([nextWait(0), nextWait(100), nextWait(101), nextWait(900)], [1000, 1000, 1010, 9000]);
});

test("a look works a project's refs folder out once, however many cards it has (AC5)", async (t) => {
  const folder = tempProject('proj', [PENDING_S1]);
  git(folder, ['init', '-q', '-b', 'main']);
  const cards = ['F1', 'F2', 'F3'].map((fid) => {
    addFeature(folder, fid, [PENDING_S1]);
    return { project: 'proj', fid, lane: 'running' };
  });
  const board = { projects: [{ id: 'proj', path: folder }], columns: { running: cards }, completed: [] } as unknown as Board;
  const read = t.mock.method(fs.promises, 'readFile');
  try {
    await createLook({ context: () => null, board: () => board, listening: () => true, changed: () => {} })();
    const looked = read.mock.calls.filter((call) => String(call.arguments[0]).endsWith('commondir'));
    assert.equal(looked.length, 1);
  } finally {
    read.mock.restore();
    cleanup(path.dirname(folder));
  }
});

test('a feature whose state cannot be read costs no other feature its detail events, and is logged once (AC5)', async (t) => {
  const folder = tempProject('proj', [PENDING_S1]);
  git(folder, ['init', '-q', '-b', 'main']);
  git(folder, ['commit', '-q', '--allow-empty', '-m', 'base']);
  git(folder, ['branch', 'feature/B']);
  const a = addFeature(folder, 'A', [PENDING_S1]);
  const b = addFeature(folder, 'B', [PENDING_S1]);
  fs.writeFileSync(b, 'base: main\nfeature-branch: feature/B\n');
  // A folder in place of the file cannot be read on any system.
  fs.rmSync(a);
  fs.mkdirSync(a);
  const cards = ['A', 'B'].map((fid) => ({ project: 'proj', fid, lane: 'running' }));
  const board = { projects: [{ id: 'proj', path: folder }], columns: { running: cards }, completed: [] } as unknown as Board;
  const warned = t.mock.method(console, 'warn', () => {});
  const told: string[] = [];
  const look = createLook({ context: () => null, board: () => board, listening: () => true, changed: (f) => void told.push(f.fid) });
  // As the worker runs it: a look that fails is warned of, and the next one is made.
  const safely = () => look().catch((error: unknown) => console.warn((error as Error).message));
  try {
    await safely();
    git(folder, ['checkout', '-q', 'feature/B']);
    git(folder, ['commit', '-q', '--allow-empty', '-m', 'work']);
    await safely();
    await safely();
    assert.deepEqual(told, ['B']);
    assert.equal(warned.mock.calls.length, 1, warned.mock.calls.map((c) => String(c.arguments[0])).join('\n'));
  } finally {
    warned.mock.restore();
    cleanup(path.dirname(folder));
  }
});
