// @vitest-environment node
// What answers at the worker's port. Every program here is a real server on a free port.
import http from 'node:http';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';
import { probeWorker } from '../../lib/main/worker-probe.js';

const open: net.Server[] = [];
const sockets = new Set<net.Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(open.splice(0).map((server) => new Promise((done) => server.close(done))));
});

function listen(server: net.Server): Promise<number> {
  open.push(server);
  server.on('connection', (socket) => { sockets.add(socket); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));
}

const answering = (status: number, headers: Record<string, string>, body: string) =>
  listen(http.createServer((_req, res) => { res.writeHead(status, headers).end(body); }));

const JSON_TYPE = { 'content-type': 'application/json' };

test('a worker that lets the app in is usable, asked as the app with GET /api/health (AC3)', async () => {
  const asked: string[] = [];
  const port = await listen(http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url} ${req.headers.origin}`);
    res.writeHead(200, { ...JSON_TYPE, 'access-control-allow-origin': 'app://harness' })
      .end('{"ok":true,"version":"0.1.0"}');
  }));
  expect(await probeWorker(port)).toBe('usable');
  expect(asked).toEqual(['GET /api/health app://harness']);
});

test("a worker that refuses the app's origin is too old (AC4)", async () => {
  // What the worker before this story answers to app://harness.
  const port = await answering(403, JSON_TYPE, '{"error":"Origin is not a loopback address of this worker"}');
  expect(await probeWorker(port)).toBe('too-old');
});

test('another program on the port is told apart from a worker (AC4)', async () => {
  expect(await probeWorker(await answering(200, { 'content-type': 'text/html' }, '<h1>hello</h1>'))).toBe('other-program');
  expect(await probeWorker(await answering(404, {}, 'Not found'))).toBe('other-program');
  expect(await probeWorker(await answering(403, {}, 'Forbidden'))).toBe('other-program');
  // Not HTTP at all.
  expect(await probeWorker(await listen(net.createServer((socket) => socket.end('SSH-2.0-sample\r\n'))))).toBe('other-program');
});

test('a program that never answers is given 2 seconds, and is told apart from one that answers (AC4)', async () => {
  const port = await listen(net.createServer(() => {}));
  const before = Date.now();
  expect(await probeWorker(port)).toBe('silent');
  // The limit itself is the criterion.
  expect(Date.now() - before).toBeGreaterThanOrEqual(1_900);
  expect(Date.now() - before).toBeLessThan(5_000);
}, 10_000);

test('with nothing on the port there is no worker (AC1)', async () => {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  open.splice(open.indexOf(server), 1);
  expect(await probeWorker(port)).toBe('none');
});

// A connection attempt that goes as the test says: it never connects, or fails after a while.
async function attempt(fails?: { after: number; code: string }): Promise<string> {
  vi.useFakeTimers();
  const request = Object.assign(new EventEmitter(), { destroy: () => {} });
  const get = vi.spyOn(http, 'get').mockImplementation(() => request as unknown as http.ClientRequest);
  try {
    let answer = 'no answer yet';
    void probeWorker(4000, 2_000).then((probe) => { answer = probe; });
    if (fails) setTimeout(() => request.emit('error', Object.assign(new Error(fails.code), { code: fails.code })), fails.after);
    await vi.advanceTimersByTimeAsync(30_000);
    return answer;
  } finally {
    get.mockRestore();
    vi.useRealTimers();
  }
}

test('only a refused connection means nothing is there; a connect time-out is silence (AC13)', async () => {
  expect(await attempt(), 'it never connects').toBe('silent');
  expect(await attempt({ after: 100, code: 'ETIMEDOUT' })).toBe('silent');
  expect(await attempt({ after: 100, code: 'EADDRNOTAVAIL' })).toBe('silent');
  // Windows takes about 2 s to refuse a closed port.
  expect(await attempt({ after: 2_500, code: 'ECONNREFUSED' })).toBe('none');
});
