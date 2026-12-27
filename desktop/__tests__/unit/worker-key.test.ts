// @vitest-environment node
// The worker's access key: where it is read, and which requests carry it.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPings, type Pings } from '../../lib/main/pings.js';
import { closingHeader } from '../../lib/main/requests.js';
import { keyFile, readKey, withKey } from '../../lib/main/worker-key.js';
import { board } from './support/board-worker.js';

const WORKER = 'http://127.0.0.1:4123';
const KEY = 'a1'.repeat(32);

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

test('the key goes to the worker and nowhere else (AC4)', () => {
  const sent = (url: string, worker: string | null = WORKER) => withKey(url, worker, { accept: 'x' }, () => KEY);
  for (const url of [`${WORKER}/api/board`, `${WORKER}/api/events?known=a`]) {
    expect(sent(url), url).toEqual({ accept: 'x', Authorization: `Bearer ${KEY}` });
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

test('a request to the worker carries one key, the real one, and none when there is none (AC4)', () => {
  const headers = { authorization: 'Bearer made-up', accept: 'x' };
  expect(withKey(`${WORKER}/api/board`, WORKER, headers, () => KEY)).toEqual({ accept: 'x', Authorization: `Bearer ${KEY}` });
  expect(headers, 'what was given is left as it was').toEqual({ authorization: 'Bearer made-up', accept: 'x' });
  expect(withKey(`${WORKER}/api/board`, WORKER, { accept: 'x' }, () => null)).toEqual({ accept: 'x' });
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

test("the pings' stream sends the key, also one that is made only after the first try (AC4)", async () => {
  const asked: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    asked.push(req.headers.authorization);
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      res.writeHead(401).end('{"error":"sample"}');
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
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const file = path.join(home, 'token');
  const lines: string[] = [];
  const nothing = () => undefined;
  pings = createPings({
    create: () => ({ show: nothing, close: nothing, on: nothing }), open: nothing, log: (line) => lines.push(line),
    key: () => readKey(file),
  });
  pings.follow(address);
  await expect.poll(() => asked, { timeout: 10_000 }).toEqual([undefined]);
  fs.writeFileSync(file, KEY);
  await expect.poll(() => lines, { timeout: 10_000 }).toEqual([`notifications: listening to ${address}`]);
  expect(asked.at(-1)).toBe(`Bearer ${KEY}`);
});
