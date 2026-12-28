// @vitest-environment node
// The one way the page talks to the worker.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { createWorkerClient } from '../../lib/worker-client/index.js';

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'worker-client');

test('getJson gives the data, or the status and message of what went wrong (AC1)', async () => {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const [status, body] = req.url === '/api/health'
      ? [200, '{"ok":true,"version":"0.1.0"}']
      : req.url === '/api/broken' ? [200, 'not json'] : [404, '{"error":"no such route"}'];
    res.writeHead(status as number, { 'content-type': 'application/json' }).end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const client = createWorkerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    expect(await client.getJson('/api/health')).toEqual({ ok: true, data: { ok: true, version: '0.1.0' } });
    expect(await client.getJson('/api/nothing')).toEqual({ ok: false, status: 404, message: 'no such route' });
    expect(await client.getJson('/api/broken')).toMatchObject({ ok: false });
    expect(asked).toEqual(['GET /api/health', 'GET /api/nothing', 'GET /api/broken']);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  // Nothing answers now: a result that says so, not a thrown error.
  const gone = await client.getJson('/api/health');
  expect(gone).toMatchObject({ ok: false });
  expect((gone as { message: string }).message.length).toBeGreaterThan(0);
});

test('a request that is never answered fails after a time limit (carried from story 7)', async () => {
  let asked = 0;
  const server = http.createServer(() => { asked += 1; });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const client = createWorkerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    const none = new Promise((done) => setTimeout(() => done('still waiting after 30 s'), 30_000).unref());
    const answer = await Promise.race([client.getJson('/api/activity'), none]);
    expect(asked, 'companion: the request arrived').toBe(1);
    expect(answer).toMatchObject({ ok: false, status: 0 });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  // It waits out a request's own time limit, 15 s, and gives up itself after 30 s.
}, 40_000);

test('only http://127.0.0.1:<port> is an address of the worker, and the folder stands alone (AC6)', () => {
  expect(() => createWorkerClient('http://127.0.0.1:4123')).not.toThrow();
  for (const address of [
    'http://evil.example', 'http://localhost:4123', 'https://127.0.0.1:4123', 'http://127.0.0.1',
    'http://127.0.0.1:4123/api', 'http://127.0.0.1:4123@evil.example', 'http://127.0.0.1.evil.example:4123',
    'http://127.0.0.1:70000', '',
  ]) {
    expect(() => createWorkerClient(address), JSON.stringify(address)).toThrow();
  }
  const sources = fs.readdirSync(clientDir).filter((name) => name.endsWith('.ts'));
  expect(sources).toContain('index.ts');
  const imported = sources.flatMap((name) =>
    [...fs.readFileSync(path.join(clientDir, name), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)]
      .map((match) => match[1]!));
  expect(imported.length).toBeGreaterThan(0);
  expect(imported.filter((from) => !/^\.\/[^/]+$/.test(from))).toEqual([]);
});
