// @vitest-environment node
// The reader of the worker's event stream. Only `fetch` is stood in for, so that the test decides where the
// bytes are cut and when a connection ends; the waits run on a false clock.
import { afterEach, expect, test, vi } from 'vitest';
import { openStream, type EventStream, type StreamEvent } from '../../lib/worker-client/stream.js';
import { FalseClock } from './support/false-clock.js';

const ADDRESS = 'http://127.0.0.1:4123';
const KNOWN = ['board', 'feature', 'issue', 'detail'];

interface Connection {
  readonly url: string;
  readonly push: (bytes: Uint8Array | string) => void;
  readonly end: () => void;
  // The reader has given this connection up.
  readonly givenUp: () => boolean;
}

// 'open' answers with a stream the test writes; 'refused' is no answer; 'unavailable' is a 503.
type Mode = 'open' | 'refused' | 'unavailable';

function standInFetch(clock: FalseClock) {
  const connections: Connection[] = [];
  // When each connection was asked for, by the false clock.
  const askedAt: number[] = [];
  let mode: Mode = 'open';
  vi.stubGlobal('fetch', async (input: unknown, init?: { signal?: AbortSignal }) => {
    askedAt.push(clock.now());
    if (mode === 'refused') throw new TypeError('fetch failed');
    if (mode === 'unavailable') return new Response('{"error":"sample"}', { status: 503 });
    let given = false;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => { controller = c; },
      cancel: () => { given = true; },
    });
    init?.signal?.addEventListener('abort', () => {
      given = true;
      try {
        controller.error(new DOMException('aborted', 'AbortError'));
      } catch {
        // Already ended.
      }
    });
    connections.push({
      url: String(input),
      push: (bytes) => controller.enqueue(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes),
      end: () => controller.close(),
      givenUp: () => given,
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  return { connections, askedAt, setMode: (next: Mode) => { mode = next; } };
}

let stream: EventStream | undefined;
afterEach(() => {
  stream?.close();
  stream = undefined;
  vi.unstubAllGlobals();
});

// Lets what has been written be read; no time passes on the false clock.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
}

async function open() {
  const clock = new FalseClock();
  const fake = standInFetch(clock);
  const events: StreamEvent[] = [];
  let lost = 0;
  stream = openStream(ADDRESS, { onEvent: (e) => events.push(e), onLost: () => { lost += 1; } }, clock);
  await settle();
  const known = () => events.filter((e) => KNOWN.includes(e.name)).map((e) => ({ name: e.name, data: e.data }));
  return { clock, ...fake, known, lost: () => lost };
}

const only = (connections: readonly Connection[]) => {
  expect(connections, 'one connection').toHaveLength(1);
  return connections[0]!;
};

test('split frames, pings and reconnecting: a frame cut at any byte arrives whole (AC5)', async () => {
  const { connections, known } = await open();
  const connection = only(connections);
  expect(connection.url).toBe(`${ADDRESS}/api/events`);
  // Two, three and four bytes to a character, so that some cuts fall inside one.
  const title = 'Caf\u00e9 \u6f22 \ud83d\ude00';
  const bytes = new TextEncoder().encode(`event: detail\r\ndata: {"project":"p","fid":"${title}"}\r\n\r\n`);
  for (let cut = 1; cut < bytes.length; cut += 1) {
    connection.push(bytes.slice(0, cut));
    await settle();
    connection.push(bytes.slice(cut));
    await settle();
  }
  for (const byte of bytes) connection.push(Uint8Array.of(byte));
  await settle();
  const expected = { name: 'detail', data: { project: 'p', fid: title } };
  expect(known()).toEqual(Array.from({ length: bytes.length }, () => expected));
});

test('split frames, pings and reconnecting: several frames in one chunk, comments, an unknown event and bad JSON (AC5)', async () => {
  const { connections, known, lost } = await open();
  only(connections).push([
    ': ping\n\n',
    'event: board\ndata: {"n":1}\n\n',
    'event: surprise\ndata: {"n":2}\n\n',
    'event: board\ndata: {broken\n\n',
    ': ping\r\n\r\n',
    'event: feature\r\ndata: {"n":3}\r\n\r\n',
    'event: issue\ndata: {"n":4}\n\nevent: detail\ndata: {"n":5}\n\n',
    // Not ended yet, so not an event yet.
    'event: board\ndata: {"n":6}\n',
  ].join(''));
  await settle();
  expect(known()).toEqual([
    { name: 'board', data: { n: 1 } },
    { name: 'feature', data: { n: 3 } },
    { name: 'issue', data: { n: 4 } },
    { name: 'detail', data: { n: 5 } },
  ]);
  expect(lost(), 'none of it loses the connection').toBe(0);
  expect(connections).toHaveLength(1);
});

test('split frames, pings and reconnecting: 45 s without a ping is a lost connection (AC5)', async () => {
  const { clock, connections, lost } = await open();
  const connection = only(connections);
  // Ten minutes of the worker's pings.
  for (let i = 0; i < 40; i += 1) {
    await clock.advance(15_000);
    connection.push(': ping\n\n');
    await settle();
  }
  expect(connection.givenUp()).toBe(false);
  expect(lost()).toBe(0);
  await clock.advance(44_999);
  expect(connection.givenUp(), 'still held just before 45 s').toBe(false);
  expect(lost()).toBe(0);
  await clock.advance(1);
  await settle();
  expect(connection.givenUp(), 'given up at 45 s').toBe(true);
  expect(lost()).toBe(1);
  await clock.advance(999);
  expect(connections, 'not before 1 s').toHaveLength(1);
  await clock.advance(1);
  expect(connections, 'again after 1 s').toHaveLength(2);
});

test.each(['refused', 'unavailable'] as const)(
  'split frames, pings and reconnecting: while the worker is %s it waits 1 s, then 2, up to 30 (AC5)',
  async (mode) => {
    const { clock, connections, askedAt, setMode } = await open();
    const connection = only(connections);
    setMode(mode);
    connection.end();
    await settle();
    const lostAt = clock.now();
    await clock.advance(10 * 60_000);
    const times = [lostAt, ...askedAt.slice(1)];
    const waits = times.slice(1).map((at, i) => at - times[i]!);
    expect(waits.slice(0, 2)).toEqual([1_000, 2_000]);
    expect(waits.length, 'it never gives up').toBeGreaterThan(15);
    expect(waits, 'never a shorter wait than the one before').toEqual([...waits].sort((a, b) => a - b));
    expect(Math.max(...waits)).toBe(30_000);
    expect(waits.slice(-5)).toEqual([30_000, 30_000, 30_000, 30_000, 30_000]);
  },
);

test('split frames, pings and reconnecting: after a good connection the wait is 1 s again (AC5)', async () => {
  const { clock, connections, lost, setMode, known } = await open();
  const first = only(connections);
  setMode('refused');
  first.end();
  await settle();
  // Some refusals, so that the waits have grown.
  await clock.advance(20_000);
  setMode('open');
  await clock.runUntil(() => connections.length === 2, 60_000);
  expect(connections).toHaveLength(2);
  const second = connections[1]!;
  second.push('event: board\ndata: {"n":1}\n\n');
  await settle();
  expect(known()).toEqual([{ name: 'board', data: { n: 1 } }]);
  const before = lost();
  second.end();
  await settle();
  expect(lost(), 'an ended stream is a lost connection').toBeGreaterThan(before);
  await clock.advance(999);
  expect(connections).toHaveLength(2);
  await clock.advance(1);
  expect(connections).toHaveLength(3);
});

test('split frames, pings and reconnecting: closing ends the connection and tries no other (AC5)', async () => {
  const { clock, connections, lost, known } = await open();
  const connection = only(connections);
  connection.push('event: board\ndata: {"n":1}\n\n');
  await settle();
  expect(known()).toHaveLength(1);
  stream!.close();
  await settle();
  expect(connection.givenUp()).toBe(true);
  await clock.advance(10 * 60_000);
  expect(connections).toHaveLength(1);
  expect(lost(), 'closing is not losing').toBe(0);
});

test('split frames, pings and reconnecting: closing while it waits to try again stops it (AC5)', async () => {
  const { clock, connections, askedAt } = await open();
  only(connections).end();
  await settle();
  await clock.advance(500);
  stream!.close();
  await clock.advance(10 * 60_000);
  expect(askedAt).toHaveLength(1);
});

// A card of a board that needs you, with its ids, as far as the stream reads it.
const needing = (...ids: string[]) =>
  ({ columns: { needsYou: [{ need: { ids } }], upNext: [], running: [], inPr: [], merged: [] }, completed: [] });
const sent = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const knownOf = (connection: Connection) => new URL(connection.url).searchParams.get('known');

async function reconnected(clock: FalseClock, connections: readonly Connection[]): Promise<Connection> {
  const before = connections.length;
  connections[before - 1]!.end();
  await settle();
  await clock.advance(1_000);
  await settle();
  expect(connections).toHaveLength(before + 1);
  return connections[before]!;
}

test('a need event is handed on, and a reconnect asks with the ids of the greeting and of the need events (AC3)', async () => {
  const { clock, connections } = await open();
  const first = only(connections);
  expect(first.url, 'the first connection knows nothing').toBe(`${ADDRESS}/api/events`);
  first.push(sent('board', needing('p/a/planGate')));
  first.push(sent('need', { project: 'p', fid: 'b', title: 'B', kind: 'question', text: 'Question: x', ids: ['p/b/question:q1'] }));
  await settle();
  const second = await reconnected(clock, connections);
  expect(knownOf(second)?.split(',').sort()).toEqual(['p/a/planGate', 'p/b/question:q1']);
  // The next greeting leaves nothing out of what is known.
  second.push(sent('board', needing('p/a/planGate')));
  await settle();
  const third = await reconnected(clock, connections);
  expect(knownOf(third)?.split(',')).toContain('p/b/question:q1');
});

test('after a greeting with nothing in it, a reconnect asks with an empty known list (AC3)', async () => {
  const { clock, connections } = await open();
  only(connections).push(sent('board', needing()));
  await settle();
  const second = await reconnected(clock, connections);
  expect(knownOf(second)).toBe('');
});

test('a connection lost before any greeting is opened again without a known list (AC3)', async () => {
  const { clock, connections } = await open();
  const second = await reconnected(clock, connections);
  expect(second.url).toBe(`${ADDRESS}/api/events`);
  // Companion: once it has been greeted, the list is sent.
  second.push(sent('board', needing('p/a/planGate')));
  await settle();
  expect(knownOf(await reconnected(clock, connections))).toBe('p/a/planGate');
});

test('a reconnect never asks with more than the 200 ids the worker takes, the newest among them (AC3)', async () => {
  const { clock, connections } = await open();
  const first = only(connections);
  first.push(sent('board', needing()));
  for (let i = 0; i < 250; i += 1) first.push(sent('need', { ids: [`p/f/question:q${i}`] }));
  await settle();
  const ids = knownOf(await reconnected(clock, connections))?.split(',') ?? [];
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.length).toBeLessThanOrEqual(200);
  expect(ids).toContain('p/f/question:q249');
});
