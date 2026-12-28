// @vitest-environment node
// The worker's access key: where it is read, and what is sent in its place.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPings, type Pings } from '../../lib/main/pings.js';
import { closingHeader } from '../../lib/main/requests.js';
import { keyFile, readKey, withPass } from '../../lib/main/worker-key.js';
import { board } from './support/board-worker.js';
import { healthBody, newSession, passFor, pathOf } from './support/prover.js';

const WORKER = 'http://127.0.0.1:4123';
const KEY = 'a1'.repeat(32);
const PASS = 'e5'.repeat(32);

let home: string;
let pings: Pings | undefined;
let close: (() => Promise<void>) | undefined;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-key-')); });
afterEach(async () => {
  pings?.stop();
  await close?.();
  pings = undefined;
  close = undefined;
  fs.rmSync(home, { recursive: true, force: true });
});

test('AC3 the pass goes to the worker and nowhere else', () => {
  const sent = (url: string, worker: string | null = WORKER) => withPass(url, worker, { accept: 'x' }, () => PASS);
  for (const url of [`${WORKER}/api/board`, `${WORKER}/api/events?known=a`]) {
    expect(sent(url), url).toEqual({ accept: 'x', Authorization: `Bearer ${PASS}` });
  }
  expect(sent('http://127.0.0.1/api/board', 'http://127.0.0.1:80')).toHaveProperty('Authorization');
  for (const url of [
    'app://harness/', 'http://127.0.0.1:4124/api/board', 'http://localhost:4123/api/board', 'https://127.0.0.1:4123/',
    'http://127.0.0.1:4123.evil.example/', 'http://127.0.0.1:4123@evil.example/', 'https://evil.example/', '',
  ]) {
    expect(sent(url), url).toEqual({ accept: 'x' });
  }
  expect(sent(`${WORKER}/api/board`, null), 'no worker yet').toEqual({ accept: 'x' });
});

test("AC3 a request to the worker carries one pass, the app's, and none when there is none", () => {
  const headers = { authorization: 'Bearer made-up', accept: 'x' };
  expect(withPass(`${WORKER}/api/board`, WORKER, headers, () => PASS)).toEqual({ accept: 'x', Authorization: `Bearer ${PASS}` });
  expect(headers, 'what was given is left as it was').toEqual({ authorization: 'Bearer made-up', accept: 'x' });
  expect(withPass(`${WORKER}/api/board`, WORKER, headers, () => null)).toEqual({ accept: 'x' });
});

test('every request to the worker closes its connection, the event stream too, so that nothing is sent twice', () => {
  for (const path of ['/api/health', '/api/board', '/api/events?known=a', '/api/features/proj/B1/finished?need=a']) {
    expect(closingHeader(`${WORKER}${path}`, WORKER), path).toEqual({ Connection: 'close' });
  }
  expect(closingHeader('app://harness/', WORKER)).toEqual({});
  expect(closingHeader(`${WORKER}/api/board`, null)).toEqual({});
});

test('the key file lies in the home the worker uses, and only a real key is read from it (AC4)', () => {
  expect(keyFile({ HARNESS_HOME: home }, '/sample')).toBe(path.join(home, 'token'));
  for (const env of [{}, { HARNESS_HOME: '' }]) {
    expect(keyFile(env, home)).toBe(path.join(home, '.harness', 'token'));
  }
  const file = path.join(home, 'token');
  expect(readKey(file), 'no file yet').toBeNull();
  fs.writeFileSync(file, `${KEY}\n`);
  expect(readKey(file)).toBe(KEY);
  for (const text of ['', 'short', `${KEY}\r\nX-Other: 1`, `${KEY.slice(1)}z`]) {
    fs.writeFileSync(file, text);
    expect(readKey(file), JSON.stringify(text)).toBeNull();
  }
});

test('AC1 the key is read as the worker reads it: either case, and after a byte order mark', () => {
  const file = path.join(home, 'token');
  const upper = 'AB'.repeat(32);
  fs.writeFileSync(file, `\uFEFF${upper}\r\n`);
  // The text of the file is the key of the proof, so its case is kept.
  expect(readKey(file)).toBe(upper);
});

test("AC9 the pings' stream opens only once there is a key to prove the worker with, and sends a pass", async () => {
  const asked: { readonly path: string; readonly authorization: string | undefined }[] = [];
  const session = newSession();
  const server = http.createServer((req, res) => {
    asked.push({ path: pathOf(req.url), authorization: req.headers.authorization });
    if (pathOf(req.url) === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(healthBody(req, KEY, session));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`event: board\ndata: ${JSON.stringify(board())}\n\n`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  const { port } = server.address() as AddressInfo;
  const address = `http://127.0.0.1:${port}`;
  const file = path.join(home, 'token');
  const lines: string[] = [];
  const nothing = () => undefined;
  let keyReads = 0;
  pings = createPings({
    create: () => ({ show: nothing, close: nothing, on: nothing }), open: nothing, log: (line) => lines.push(line),
    key: () => { keyReads += 1; return readKey(file); },
  });
  pings.follow(address);
  // A second try has been made by then, unless a stream was opened at the first.
  await expect.poll(() => keyReads >= 2 || lines.length > 0, { timeout: 10_000 }).toBe(true);
  expect(asked.filter((request) => request.path === '/api/events'), 'no stream without a key').toEqual([]);
  fs.writeFileSync(file, KEY);
  await expect.poll(() => lines, { timeout: 15_000 }).toEqual([`notifications: listening to ${address}`]);
  expect(asked.filter((request) => request.path === '/api/events').map((request) => request.authorization))
    .toEqual([`Bearer ${passFor(KEY, port, session)}`]);
  // Its two waits may take 25 s together.
}, 30_000);
