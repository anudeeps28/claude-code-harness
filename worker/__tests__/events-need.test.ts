// `event: need` of the event stream: what is new for each connection, its sentence and the ids a client already
// knows. The sentences and ids are the plan's, written by hand.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import { createEventHub } from '../lib/events.js';
import { startServer } from '../lib/server.js';
import { branchOf, feature, gitAt, mergeCommit, save } from './proof-helpers.js';
import { addFeature, addIssue, allCards, atStep, emptyProject, question } from './board-world.js';
import type { Story } from './board-world.js';
import { cleanup, postJson, request, tempHome, useToken } from './helpers.js';
import { startRig } from './run-helpers.js';
import { STAY, turnEndingWith } from './turn-helpers.js';
import { SseParser, now, openEvents, waitFor, writeProjectsFile } from './sse.js';
import type { SseClient } from './sse.js';

// Well under the minute check, and room for a slow Windows computer.
const ARRIVES_MS = 5000;
// Timing is the criterion: an announcement that must not come would be here by then (150 ms debounce, 500 ms at most).
const QUIET_MS = 1500;
// The OS watch needs a moment to be live, and with no refresh a write before that is lost.
const ARM_MS = 300;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface NeedEvent {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
  readonly kind: string;
  readonly text: string;
  readonly ids: readonly string[];
}

const STUCK: readonly Story[] = [{ sid: 's10', status: 'committed' }, { sid: 's20', status: 'stuck' }];
const STUCK_LINE = 'story=s20 event=story-stuck phase=coding detail="SAMPLE_KEY is missing from .env.test"';
const STUCK_AT = '2026-12-10T10:00:00Z';

// What one Feature is written as: calm, asking, at its plan gate or stuck.
const calm = (project: string, fid: string, title: string) => addFeature(project, fid, { title, stories: atStep('code') });
const asks = (project: string, fid: string, title: string, ...questions: unknown[]) =>
  addFeature(project, fid, { title, stories: atStep('code'), questions });
const gate = (project: string, fid: string, title: string, plan = '# Plan\n') =>
  addFeature(project, fid, { title, approved: false, plan });
const stuck = (project: string, fid: string, title: string, log: readonly string[] = [STUCK_LINE]) =>
  addFeature(project, fid, { title, stories: STUCK, log });

interface World {
  readonly home: string;
  readonly project: string;
  // A server with none of the watcher's refreshes; closed at the end.
  readonly serve: () => Promise<number>;
  readonly stop: () => Promise<void>;
  // A connection that has had its greeting; closed at the end.
  readonly connect: (port: number, query?: string) => Promise<SseClient>;
}

async function inWorld(run: (world: World) => Promise<void>): Promise<void> {
  const home = tempHome();
  const project = emptyProject('proj');
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  const clients: SseClient[] = [];
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  const stop = async () => {
    const running = server;
    server = undefined;
    await running?.close();
  };
  try {
    await run({
      home,
      project,
      stop,
      serve: async () => {
        server = await startServer({ home, port: 0, timings: { catchUpMs: [] } });
        useToken(server.port, home);
        return server.port;
      },
      connect: async (port, query = '') => {
        const client = await openEvents(port, `/api/events${query}`);
        clients.push(client);
        assert.equal(client.status, 200, `GET /api/events${query} must answer 200`);
        await waitFor(() => client.parser.frames.find((f) => f.event === 'board'), ARRIVES_MS, 'the board greeting');
        await pause(ARM_MS);
        return client;
      },
    });
  } finally {
    for (const client of clients) client.close();
    await stop();
    cleanup(home, path.dirname(project));
  }
}

const needsOf = (client: SseClient): NeedEvent[] =>
  client.parser.frames.filter((f) => f.event === 'need').map((f) => f.data as NeedEvent);

// Waits until the connection has had `count` announcements, and gives them all.
async function announced(client: SseClient, count: number, what: string): Promise<NeedEvent[]> {
  await waitFor(() => (needsOf(client).length >= count ? true : undefined), ARRIVES_MS, what);
  return needsOf(client);
}

const fidsOf = (events: readonly NeedEvent[]) => events.map((e) => e.fid);

// The ids on the cards of a connection's greeting, as a client learns them.
const greetingIds = (client: SseClient): string[] =>
  allCards(client.parser.frames[0]?.data as Board)
    .flatMap((c) => (c.need as { ids?: readonly string[] } | null)?.ids ?? []).sort();

const known = (ids: readonly string[]) => `?known=${ids.map(encodeURIComponent).join(',')}`;

test('a new need is announced once, with its sentence (AC1)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    const client = await connect(await serve());
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour should it be?'));
    const [first] = await announced(client, 1, 'the announcement of the question');
    assert.deepEqual(first, {
      project: 'proj', fid: 'asks', title: 'Pretend umbrella rental', kind: 'question',
      text: 'Question: Which colour should it be?', ids: ['proj/asks/question:q1'],
    });
    // The same need, written again with a change beside it.
    asks(project, 'asks', 'Pretend umbrella rental, renamed', question('q1', 'Which colour should it be?'));
    await pause(QUIET_MS);
    assert.equal(needsOf(client).length, 1, 'once');
  });
});

test('a plan gate and a stuck story are announced with their sentences and ids (AC1)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'gate', 'Pretend kite shop');
    calm(project, 'stuck', 'Pretend teapot club');
    const client = await connect(await serve());
    gate(project, 'gate', 'Pretend kite shop');
    const [first] = await announced(client, 1, 'the announcement of the plan gate');
    assert.deepEqual(first, {
      project: 'proj', fid: 'gate', title: 'Pretend kite shop', kind: 'planGate',
      text: 'The plan is ready for you to review', ids: ['proj/gate/planGate'],
    });
    stuck(project, 'stuck', 'Pretend teapot club');
    const [, second] = await announced(client, 2, 'the announcement of the stuck story');
    assert.deepEqual(second, {
      project: 'proj', fid: 'stuck', title: 'Pretend teapot club', kind: 'stuck',
      text: 'Story 2 is stuck: SAMPLE_KEY is missing from .env.test', ids: [`proj/stuck/stuck:s20:${STUCK_AT}`],
    });
  });
});

test('several new needs in one Feature at once are one announcement (AC1)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    calm(project, 'other', 'Pretend kite shop');
    const client = await connect(await serve());
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'), question('q2', 'Which size?'));
    const [first] = await announced(client, 1, 'the announcement of the two questions');
    assert.deepEqual([...(first?.ids ?? [])].sort(), ['proj/asks/question:q1', 'proj/asks/question:q2']);
    assert.match(first?.text ?? '', /^Question: Which (colour|size)\?$/);
    await pause(QUIET_MS);
    asks(project, 'other', 'Pretend kite shop', question('q1', 'Which string?'));
    assert.deepEqual(fidsOf(await announced(client, 2, 'the later need')), ['asks', 'other']);
  });
});

test('nothing for what was there at connect, or was announced (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'), question('q2', 'Which size?'));
    gate(project, 'gate', 'Pretend kite shop');
    stuck(project, 'stuck', 'Pretend teapot club');
    calm(project, 'later', 'Pretend candle barn');
    const client = await connect(await serve());

    // One of the two questions is answered; the plan is edited while it waits; the stuck card is written again.
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?', 'home'), question('q2', 'Which size?'));
    gate(project, 'gate', 'Pretend kite shop', '# Plan\n\nAn edited line.\n');
    stuck(project, 'stuck', 'Pretend teapot club, renamed');
    await pause(QUIET_MS);
    assert.ok(client.parser.frames.some((f) => f.event === 'feature'), 'companion: the changes did reach the stream');
    assert.deepEqual(needsOf(client), []);

    asks(project, 'later', 'Pretend candle barn', question('q1', 'Which wick?'));
    await announced(client, 1, 'the one real need');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(client)), ['later']);
  });
});

test('one client is told what another had at connect, and each is told once (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'first', 'Pretend umbrella rental');
    calm(project, 'second', 'Pretend kite shop');
    const port = await serve();
    const early = await connect(port);
    asks(project, 'first', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    await announced(early, 1, 'the early client is told of the first need');
    const late = await connect(port);
    asks(project, 'second', 'Pretend kite shop', question('q1', 'Which string?'));
    await announced(early, 2, 'the early client is told of the second need');
    await announced(late, 1, 'the late client is told of the second need');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(early)), ['first', 'second']);
    assert.deepEqual(fidsOf(needsOf(late)), ['second'], 'what was there at its connect is not told to it');
  });
});

test('known ids after a restart: only what came in between is announced, once (AC3)', async () => {
  await inWorld(async ({ project, serve, stop, connect }) => {
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    gate(project, 'gate', 'Pretend kite shop');
    calm(project, 'between', 'Pretend teapot club');
    calm(project, 'later', 'Pretend candle barn');
    const before = await connect(await serve());
    const ids = greetingIds(before);
    assert.deepEqual(ids, ['proj/asks/question:q1', 'proj/gate/planGate'], 'companion: the greeting carries the ids');
    before.close();
    await stop();

    stuck(project, 'between', 'Pretend teapot club');
    const after = await connect(await serve(), known(ids));
    await announced(after, 1, 'the need that came up while the worker was off');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(after)), ['between']);
    assert.equal(after.parser.frames[0]?.event, 'board', 'the greeting comes first');

    asks(project, 'later', 'Pretend candle barn', question('q1', 'Which wick?'));
    await announced(after, 2, 'a need after the reconnect');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(after)), ['between', 'later']);
  });
});

test('an empty known list announces every need on the board, once (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    gate(project, 'gate', 'Pretend kite shop');
    const client = await connect(await serve(), '?known=');
    await announced(client, 2, 'both needs');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(client)).sort(), ['asks', 'gate']);
  });
});

test('more than 200 ids or a malformed value is 400 (AC3)', async () => {
  await inWorld(async ({ serve }) => {
    const port = await serve();
    const many = (count: number) => known(Array.from({ length: count }, (_, i) => `proj/asks/question:q${i}`));
    const statusOf = async (query: string) => {
      const client = await openEvents(port, `/api/events${query}`);
      client.close();
      return client.status;
    };
    assert.equal(await statusOf(many(200)), 200, '200 ids are taken');
    assert.equal(await statusOf(known(['proj/g/planGate', `proj/s/stuck:s20:${STUCK_AT}`])), 200, 'each kind of id is taken');
    assert.equal(await statusOf(many(201)), 400, '201 ids are too many');
    for (const bad of ['nonsense', 'proj/asks/other:q1', '%3Cscript%3E', 'proj/g/planGate,,']) {
      assert.equal(await statusOf(`?known=${bad}`), 400, `known=${bad}`);
    }
  });
});

test('the minute check also finds a new need (AC1)', async () => {
  const project = emptyProject('proj');
  calm(project, 'asks', 'Pretend umbrella rental');
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const hub = createEventHub({
    board: () => buildBoard([{ id: 'proj', path: project }], { now: new Date(), workerRuns: new Set() }),
  });
  const parser = new SseParser();
  const stream = new PassThrough();
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => parser.push(chunk, now()));
  // setTimeout is faked here, so the waiting goes by the real clock, turn by turn.
  const turns = async (ms: number, done: () => boolean) => {
    const end = now() + ms;
    while (!done() && now() < end) await new Promise((r) => setImmediate(r));
  };
  const needs = () => parser.frames.filter((f) => f.event === 'need').map((f) => (f.data as NeedEvent).ids);
  try {
    await hub.addClient(stream);
    await turns(15_000, () => parser.frames.length > 0);
    // No notify: no watched file tells of it.
    asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    mock.timers.tick(60_000);
    await turns(15_000, () => needs().length > 0);
    await turns(500, () => false);
    assert.deepEqual(needs(), [['proj/asks/question:q1']]);
    mock.timers.tick(60_000);
    await turns(1500, () => false);
    assert.equal(needs().length, 1, 'the next minute does not tell it again');
  } finally {
    hub.close();
    stream.destroy();
    mock.timers.reset();
    cleanup(path.dirname(project));
  }
});

const LATER_AT = '2026-12-10T11:00:00Z';
const stuckLineAt = (ts: string) => `ts=${ts} ${STUCK_LINE}`;

// Writes, waits until it would have been announced, and gives the ids of every announcement so far.
async function after(client: SseClient, write: () => void): Promise<string[][]> {
  write();
  await pause(QUIET_MS);
  return needsOf(client).map((e) => [...e.ids]);
}

test('a story marked stuck before its log line is one need; stuck again later is another (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'stuck', 'Pretend teapot club');
    const client = await connect(await serve());
    const untimed = ['proj/stuck/stuck:s20:'];
    stuck(project, 'stuck', 'Pretend teapot club', []);
    await announced(client, 1, 'the story marked stuck, with no line yet');
    assert.deepEqual(await after(client, () => stuck(project, 'stuck', 'Pretend teapot club', [stuckLineAt(STUCK_AT)])),
      [untimed], 'the line appended announces nothing');
    assert.deepEqual(await after(client, () => stuck(project, 'stuck', 'Pretend teapot club', [stuckLineAt(LATER_AT)])),
      [untimed, [`proj/stuck/stuck:s20:${LATER_AT}`]], 'a later story-stuck time is announced once more');
  });
});

test('a question answered and asked again under its id is announced once more (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    const client = await connect(await serve());
    const ask = (text: string, answer: string | null = null) => () =>
      asks(project, 'asks', 'Pretend umbrella rental', question('q1', text, answer));
    ask('Which colour?')();
    await announced(client, 1, 'the question');
    assert.equal((await after(client, ask('Which colour?', 'home'))).length, 1, 'answered');
    ask('Which size?')();
    await announced(client, 2, 'the question asked again in new words');
    assert.equal((await after(client, ask('Which size?'))).length, 2, 'once');
  });
});

test('a need unreadable for one build and back, or answered and unchanged, is not announced again (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    const file = path.join(project, 'tasks', 'features', 'asks', 'questions.json');
    const state = path.join(project, 'tasks', 'features', 'asks', 'feature-state.md');
    const ask = () => asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    const client = await connect(await serve());
    ask();
    await announced(client, 1, 'the question');
    const frames = () => client.parser.frames.length;
    for (const broken of [file, state]) {
      const before = frames();
      await after(client, () => fs.writeFileSync(broken, broken === file ? '[{"id":' : ''));
      assert.ok(frames() > before, 'companion: the stream saw the unreadable file');
      assert.equal((await after(client, ask)).length, 1, `back after an unreadable ${path.basename(broken)}`);
    }
  });
});

test('a question asked again and announced is not announced again after a reconnect (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    const port = await serve();
    const first = await connect(port);
    const ask = (text: string, answer: string | null = null) =>
      asks(project, 'asks', 'Pretend umbrella rental', question('q1', text, answer));
    ask('Which colour?');
    await announced(first, 1, 'the question');
    await after(first, () => ask('Which colour?', 'home'));
    ask('Which size?');
    const [, again] = await announced(first, 2, 'the question asked again');
    first.close();
    // What the app holds: the ids of its need events, the closed one among them.
    const second = await connect(port, known(again?.ids ?? []));
    await pause(QUIET_MS);
    assert.deepEqual(needsOf(second), []);
  });
});

test('a feature-state.md gone for one build and back is no second announcement (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'asks', 'Pretend umbrella rental');
    const state = path.join(project, 'tasks', 'features', 'asks', 'feature-state.md');
    const ask = () => asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    const client = await connect(await serve());
    ask();
    await announced(client, 1, 'the question');
    const before = client.parser.frames.length;
    // The folder and its questions stay; without its state the card shows no need.
    await after(client, () => fs.rmSync(state));
    assert.ok(client.parser.frames.length > before, 'companion: the stream saw the file gone');
    assert.equal((await after(client, ask)).length, 1);
  });
});

test('a project registered while a client listens has its waiting need announced once (AC3)', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    calm(project, 'calm', 'Pretend candle barn');
    const second = emptyProject('second');
    try {
      asks(second, 'waits', 'Pretend kite shop', question('q1', 'Which string?'));
      const port = await serve();
      const client = await connect(port);
      const added = await postJson(port, '/api/projects', { path: second });
      assert.equal(added.status, 201);
      await announced(client, 1, 'the need that waits in the new project');
      await pause(QUIET_MS);
      assert.deepEqual(fidsOf(needsOf(client)), ['waits']);
    } finally {
      cleanup(path.dirname(second));
    }
  });
});

test('a parked feature needs nobody, and its question is told once it is back in line (AC3)', async () => {
  await inWorld(async ({ home, project, serve, connect }) => {
    calm(project, 'calm', 'Pretend candle barn');
    asks(project, 'later', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    asks(project, 'open', 'Pretend kite shop', question('q1', 'Which string?'));
    // It has no task file, so nothing is ever started for it.
    const queued = (parked: boolean) => fs.writeFileSync(path.join(home, 'queue.json'),
      JSON.stringify({ items: [{ project: 'proj', fid: 'later', ...(parked ? { parked: true } : {}) }] }));
    queued(true);
    const client = await connect(await serve(), known([]));
    await announced(client, 1, 'companion: the question of the feature that is not parked');
    await pause(QUIET_MS);
    const later = allCards(client.parser.frames[0]?.data as Board).find((c) => c.fid === 'later');
    assert.deepEqual([later?.position, later?.need], [null, null]);
    assert.deepEqual(fidsOf(needsOf(client)), ['open'], 'nothing for the parked one');

    queued(false);
    calm(project, 'calm', 'Pretend candle barn, renamed');
    const [, told] = await announced(client, 2, 'the question of the feature that is back in line');
    assert.deepEqual([told?.fid, told?.ids], ['later', ['proj/later/question:q1']]);
  });
});

test('the announcement is not lost when the board hands on a copy of the need (AC1)', async () => {
  const project = emptyProject('proj');
  asks(project, 'asks', 'Pretend umbrella rental', question('q1', 'Which colour?'));
  const copied = async (): Promise<Board> => {
    const board = await buildBoard([{ id: 'proj', path: project }], { now: new Date(), workerRuns: new Set() });
    const copy = (card: Board['completed'][number]) => ({ ...card, need: card.need === null ? null : { ...card.need } });
    return { ...board, columns: { ...board.columns, needsYou: board.columns.needsYou.map(copy) } };
  };
  const hub = createEventHub({ board: copied });
  const parser = new SseParser();
  const stream = new PassThrough();
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => parser.push(chunk, now()));
  try {
    await hub.addClient(stream, []);
    const need = await waitFor(() => parser.frames.find((f) => f.event === 'need'), ARRIVES_MS, 'the need of the copy');
    assert.equal((need.data as NeedEvent).text, 'Question: Which colour?');
  } finally {
    hub.close();
    stream.destroy();
    cleanup(path.dirname(project));
  }
});

test('AC3 a merged Feature that another waits for is announced once, and not again after a No', async () => {
  await inWorld(async ({ project, serve, connect }) => {
    gitAt(project, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(project, '.gitignore'), 'tasks/\n');
    gitAt(project, ['add', '.gitignore']);
    gitAt(project, ['commit', '-q', '-m', 'base']);
    feature(project, 'B1', { stories: ['b-1'] });
    addIssue(project, 'B1', 'Feature B1');
    mergeCommit(project, save(project, branchOf('B1'), 'b-1'));
    const port = await serve();
    const client = await connect(port);
    addIssue(project, 'F2', 'Waiting feature', ['B1']);
    const [first] = await announced(client, 1, 'the announcement of the question');
    assert.deepEqual([first?.fid, first?.kind, first?.ids.length], ['B1', 'finished', 1]);
    const again = await connect(port, known(first?.ids ?? []));
    assert.equal(again.status, 200, 'its id is one a client may say it knows');

    const reply = await request(port, 'POST', `/api/features/proj/B1/more?need=${encodeURIComponent(first?.ids[0] ?? '')}`);
    assert.equal(reply.status, 202, reply.text);
    await pause(QUIET_MS);
    assert.deepEqual([needsOf(client).length, needsOf(again).length], [1, 0]);
  });
});

test('a parked Feature sends no notification (AC10)', async () => {
  await inWorld(async ({ home, project, serve, connect }) => {
    calm(project, 'aside', 'Pretend umbrella rental');
    calm(project, 'other', 'Pretend candle barn');
    fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items: [{ project: 'proj', fid: 'aside', parked: true }] }));
    const client = await connect(await serve());
    asks(project, 'aside', 'Pretend umbrella rental', question('q1', 'Which colour?'));
    asks(project, 'other', 'Pretend candle barn', question('q1', 'Which wick?'));
    await announced(client, 1, 'the one that is not parked');
    await pause(QUIET_MS);
    assert.deepEqual(fidsOf(needsOf(client)), ['other']);
  });
});

test('a run that waits for you is announced, with an id a client can send back (AC2)', async () => {
  const rig = await startRig({ stub: { script: [{ claim: true }, ...turnEndingWith('Which of the two names?'), STAY] } });
  const clients: SseClient[] = [];
  try {
    const client = await openEvents(rig.worker.port, '/api/events');
    clients.push(client);
    await waitFor(() => client.parser.frames.find((f) => f.event === 'board'), ARRIVES_MS, 'the board greeting');
    await rig.started('proj', 'F1');
    const [event] = await announced(client, 1, 'the wait is announced');
    assert.deepEqual([event?.fid, event?.kind, event?.ids.length], ['F1', 'waiting', 1]);
    const again = await openEvents(rig.worker.port, `/api/events?known=${encodeURIComponent(event?.ids[0] ?? '')}`);
    clients.push(again);
    assert.equal(again.status, 200);
  } finally {
    for (const client of clients) client.close();
    await rig.dispose();
  }
});
