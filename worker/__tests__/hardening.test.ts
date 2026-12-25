import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { HttpError } from '../lib/http-json.js';
import { readProjects } from '../lib/projects.js';
import { readSettings, writeFileAtomic } from '../lib/settings.js';
import { spawnWorker, request, tempHome, cleanup, workerDir, tokenFor } from './helpers.js';

const BOM = '﻿';

function homeWith(file: string, content: string | null): string {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  if (content === null) fs.mkdirSync(path.join(home, file));
  else fs.writeFileSync(path.join(home, file), content);
  return home;
}

function throwsHttp(fn: () => unknown, status: number, pattern: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof HttpError, `expected an HttpError, got ${String(error)}`);
    assert.equal(error.status, status);
    assert.match(error.message, pattern);
    return true;
  });
}

test('the worker test script has no shell glob and uses the runner (finding 1)', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(workerDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(manifest.scripts['test'], 'tsc -p tsconfig.json && node __tests__/run.mjs');
  assert.ok(fs.existsSync(path.join(workerDir, '__tests__', 'run.mjs')), 'worker/__tests__/run.mjs is missing');
});

test('readProjects: missing file is empty, anything else broken names projects.json (finding 3)', () => {
  const empty = tempHome();
  assert.deepEqual(readProjects(empty), []);
  const cases: Array<[string, string | null]> = [['invalid JSON', '{nope'], ['wrong shape', '{"projects": 5}'], ['unreadable', null]];
  for (const [label, content] of cases) {
    const home = homeWith('projects.json', content);
    try {
      throwsHttp(() => readProjects(home), 500, /projects\.json/);
    } catch (error) {
      throw new Error(`${label}: ${String(error)}`);
    } finally {
      cleanup(path.dirname(home));
    }
  }
  const bom = homeWith('projects.json', `${BOM}{"projects":[{"id":"a","path":"/x"}]}`);
  try {
    assert.deepEqual(readProjects(bom), [{ id: 'a', path: '/x' }]);
  } finally {
    cleanup(path.dirname(bom));
  }
});

test('readSettings: a BOM is stripped and bad JSON is named plainly (finding 3, 9)', () => {
  const bom = homeWith('settings.json', `${BOM}{"port": 4555}`);
  const bad = homeWith('settings.json', '{nope');
  try {
    assert.deepEqual(readSettings(bom, {}), { port: 4555 });
    const file = path.join(bad, 'settings.json');
    assert.throws(() => readSettings(bad, {}), (error: unknown) => (error as Error).message === `${file} is not valid JSON`);
  } finally {
    cleanup(path.dirname(bom), path.dirname(bad));
  }
});

test('writeFileAtomic removes its temp file when the rename fails (finding 9)', () => {
  const home = homeWith('target', null);
  try {
    assert.throws(() => writeFileAtomic(path.join(home, 'target'), 'x'));
    assert.deepEqual(fs.readdirSync(home), ['target'], 'a temp file was left behind');
  } finally {
    cleanup(path.dirname(home));
  }
});

test('sources use realpathSync.native (finding 4)', () => {
  const text = fs.readFileSync(path.join(workerDir, 'lib', 'projects.ts'), 'utf8');
  assert.match(text, /realpathSync\.native\(/);
  assert.doesNotMatch(text, /realpathSync\(/);
});

function raw(port: number, head: string, timeoutMs = 4000): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let out = '';
    const timer = setTimeout(() => { socket.destroy(); resolve(`TIMEOUT ${out}`); }, timeoutMs);
    socket.on('data', (chunk) => { out += chunk.toString(); });
    socket.on('close', () => { clearTimeout(timer); resolve(out); });
    socket.on('error', () => undefined);
    socket.write(head);
  });
}

test('the Host and Origin guard ignores case (finding 6)', async () => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  try {
    const reply = await request(worker.port, 'GET', '/api/health', {
      headers: { host: `LocalHost:${worker.port}`, origin: `HTTP://LOCALHOST:${worker.port}` },
    });
    assert.equal(reply.status, 200);
    const foreign = await request(worker.port, 'GET', '/api/health', { headers: { host: 'evil.example' } });
    assert.equal(foreign.status, 403);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});

test('a declared body over the limit gets 413 at once (finding 7)', async () => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  try {
    const auth = `Authorization: Bearer ${tokenFor(worker.port)}`;
    const head = `POST /api/projects HTTP/1.1\r\nHost: 127.0.0.1:${worker.port}\r\n${auth}\r\ncontent-type: application/json\r\ncontent-length: 10000000\r\nconnection: close\r\n\r\n`;
    const out = await raw(worker.port, head);
    assert.match(out, /^HTTP\/1\.1 413/, out);
    // A chunked body that grows past the limit is cut off with 413 too.
    const chunk = 'x'.repeat(8192);
    let body = '';
    for (let i = 0; i < 16; i++) body += `${chunk.length.toString(16)}\r\n${chunk}\r\n`;
    const chunked = `POST /api/projects HTTP/1.1\r\nHost: 127.0.0.1:${worker.port}\r\n${auth}\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n${body}`;
    assert.match(await raw(worker.port, chunked), /^HTTP\/1\.1 413/);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});

test('a request target that is not a path is a 400, never a 500 (finding 8)', async () => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  try {
    for (const target of ['foo', '//[', 'http://127.0.0.1/api/health']) {
      const out = await raw(worker.port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${worker.port}\r\nconnection: close\r\n\r\n`);
      assert.match(out, /^HTTP\/1\.1 400/, `target ${target}: ${out}`);
      // Node's own parser answers a bare "foo" with a body-less 400; the others reach the worker's JSON error.
      if (target !== 'foo') assert.match(out, /"error"/);
    }
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});
