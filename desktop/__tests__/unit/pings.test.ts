// @vitest-environment node
// The pings of Electron's main process. A real program stands in for the worker's stream; only the system's
// notification is stood in for.
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { createPings, type Ping, type Pings } from '../../lib/main/pings.js';
import { board, card } from './support/board-worker.js';

let pings: Pings | undefined;
let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  pings?.stop();
  pings = undefined;
  for (const close of closers) await close();
  closers = [];
});

const until = (check: () => void) => expect.poll(() => { check(); return true; }, { timeout: 10_000 }).toBe(true);

async function streamWorker(first = board(), greets = true) {
  const asked: URL[] = [];
  const streams = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    asked.push(new URL(req.url ?? '/', 'http://127.0.0.1'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (greets) res.write(`event: board\ndata: ${JSON.stringify(first)}\n\n`);
    streams.add(res);
    res.on('close', () => streams.delete(res));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    streams: () => streams.size,
    send: (name: string, data: unknown) => streams.forEach((res) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)),
    need: (fid: string, title: string, text: string) => streams.forEach((res) => res.write(
      `event: need\ndata: ${JSON.stringify({ project: 'shop', fid, title, kind: 'question', text, ids: [`shop/${fid}/question:q1`] })}\n\n`)),
  };
}

function start() {
  const made: { readonly words: { title: string; body: string }; readonly events: EventEmitter; shown: number }[] = [];
  const lines: string[] = [];
  const opened: string[] = [];
  pings = createPings({
    create: (words) => {
      const events = new EventEmitter();
      const entry = { words: { ...words }, events, shown: 0 };
      made.push(entry);
      return {
        show: () => { entry.shown += 1; },
        close: () => undefined,
        on: (name: string, listener: (...args: unknown[]) => void) => events.on(name, listener),
      } as Ping;
    },
    open: (cardName) => opened.push(cardName),
    log: (line) => lines.push(line),
  });
  return { made, lines, opened };
}

test('a need is shown with the feature’s name and the sentence, and a click opens its card (AC1)', async () => {
  const worker = await streamWorker();
  const { made, opened } = start();
  pings!.follow(worker.address);
  await until(() => expect(worker.streams()).toBe(1));
  worker.need('umbrellas', 'Pretend umbrella rental', 'Question: Which colour?');
  await until(() => expect(made).toHaveLength(1));
  expect(made[0]!.words).toEqual({ title: 'Pretend umbrella rental', body: 'Question: Which colour?' });
  expect(made[0]!.shown).toBe(1);
  expect(opened, 'nothing is opened before a click').toEqual([]);
  made[0]!.events.emit('click', {});
  expect(opened).toEqual(['shop/umbrellas']);
});

test('a refused notification is reported (AC5)', async () => {
  const worker = await streamWorker();
  const { made, lines } = start();
  pings!.follow(worker.address);
  await until(() => expect(worker.streams()).toBe(1));
  worker.need('umbrellas', 'Pretend umbrella rental', 'Question: Which colour?');
  await until(() => expect(made).toHaveLength(1));
  made[0]!.events.emit('failed', {}, 'a made-up refusal');
  expect(lines.filter((line) => line.includes('a made-up refusal'))).toHaveLength(1);
  // It goes on working.
  worker.need('kites', 'Pretend kite shop', 'Question: Which string?');
  await until(() => expect(made).toHaveLength(2));
  expect(made[1]!.shown).toBe(1);
});

test('a worker at a new address is asked with the ids the app knows (AC3)', async () => {
  const seen = card('shop', 'seen', 'Seen', { need: { kind: 'planGate', text: 't', body: 'b', answers: [], ids: ['shop/seen/planGate'] } });
  const first = await streamWorker(board({ needsYou: [seen] }));
  const { made } = start();
  pings!.follow(first.address);
  await until(() => expect(first.streams()).toBe(1));
  first.need('umbrellas', 'Pretend umbrella rental', 'Question: Which colour?');
  await until(() => expect(made).toHaveLength(1));
  expect(first.asked[0]!.searchParams.has('known'), 'the first connection knows nothing').toBe(false);
  const second = await streamWorker();
  pings!.follow(second.address);
  await until(() => expect(second.streams()).toBe(1));
  expect(second.asked[0]!.searchParams.get('known')?.split(',').sort())
    .toEqual(['shop/seen/planGate', 'shop/umbrellas/question:q1']);
  await until(() => expect(first.streams(), 'the old worker is left').toBe(0));
});

// A card with these ids, on a board and in a `feature` event.
const needing = (ids: readonly string[]) =>
  card('shop', 't', 'Pretend', { need: { kind: 'stuck', text: 't', body: 'b', answers: [], ids } });

// Connects again and gives the ids the app then says it knows.
async function knownAgain(worker: Awaited<ReturnType<typeof streamWorker>>): Promise<readonly string[]> {
  const before = worker.asked.length;
  pings!.follow(worker.address);
  await until(() => expect(worker.asked.length).toBe(before + 1));
  await until(() => expect(worker.streams()).toBe(1));
  return worker.asked[before]!.searchParams.get('known')?.split(',').filter(Boolean) ?? [];
}

for (const [name, data] of [
  ['feature', (ids: readonly string[]) => ({ project: 'shop', fid: 't', column: 'needsYou', card: needing(ids) })],
  ['board', (ids: readonly string[]) => board({ needsYou: [needing(ids)] })],
] as const) {
  test(`a stuck story read before its log line is known by its time once a ${name} event has it, over a lost connection (AC3)`, async () => {
    const worker = await streamWorker();
    const { made, lines } = start();
    pings!.follow(worker.address);
    await until(() => expect(lines.join('\n')).toContain('notifications: listening'));
    worker.send('need', { project: 'shop', fid: 't', title: 'T', kind: 'stuck', text: 'Story 1 is stuck', ids: ['shop/t/stuck:s1:'] });
    await until(() => expect(made).toHaveLength(1));
    const timed = 'shop/t/stuck:s1:2026-12-10T10:00:00Z';
    worker.send(name, data([timed]));
    // Timing: nothing shows that the event has been read.
    await new Promise((done) => setTimeout(done, 300));
    expect(await knownAgain(worker)).toEqual([timed]);
  });
}

test('one line says the app is listening, once the worker has greeted it (AC1)', async () => {
  const silent = await streamWorker(board(), false);
  const { lines } = start();
  pings!.follow(silent.address);
  await until(() => expect(silent.streams()).toBe(1));
  expect(lines).toEqual([]);
  silent.send('board', board());
  await until(() => expect(lines).toEqual([`notifications: listening to ${silent.address}`]));
  silent.send('board', board());
  await new Promise((done) => setTimeout(done, 300));
  expect(lines).toHaveLength(1);
});
