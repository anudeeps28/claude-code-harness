import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  spawnWorker, request, postJson, tempDir, tempHome, makeFolder, readProjectsFile, cleanup,
} from './helpers.js';

test('two projects added are in projects.json and GET /api/projects (AC2)', async () => {
  const home = tempHome();
  const base = tempDir();
  const alpha = makeFolder(base, 'alpha');
  const beta = makeFolder(base, 'beta');
  const worker = await spawnWorker({ home });
  let stopped = false;
  try {
    for (const folder of [alpha, beta]) {
      assert.equal((await postJson(worker.port, '/api/projects', { path: folder })).status, 201);
    }
    const expected = [{ id: 'alpha', path: alpha }, { id: 'beta', path: beta }];
    // Read back from disk, not from the worker's memory.
    const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'projects.json'), 'utf8')) as { projects: unknown };
    assert.deepEqual(onDisk, { projects: expected });
    const listed = await request(worker.port, 'GET', '/api/projects');
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json, expected);

    // A new worker on the same home reads the same list back (nothing deleted yet).
    await worker.stop();
    stopped = true;
    const again = await spawnWorker({ home });
    try {
      assert.deepEqual((await request(again.port, 'GET', '/api/projects')).json, expected);
    } finally {
      await again.stop();
    }
  } finally {
    if (!stopped) await worker.stop();
    cleanup(path.dirname(home), base);
  }
});

test('a second folder with the same name gets the id with -2 (AC2)', async () => {
  const home = tempHome();
  const one = makeFolder(tempDir(), 'app');
  const two = makeFolder(tempDir(), 'app');
  const worker = await spawnWorker({ home });
  try {
    assert.equal((await postJson(worker.port, '/api/projects', { path: one })).status, 201);
    const reply = await postJson(worker.port, '/api/projects', { path: two });
    assert.equal(reply.status, 201);
    const added = reply.json as { id: string; path: string; note: string };
    assert.deepEqual(Object.keys(added).sort(), ['id', 'note', 'path']);
    assert.equal(added.id, 'app-2');
    assert.equal(added.path, two);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(one), path.dirname(two));
  }
});

test('bad project paths are refused (AC6)', async () => {
  const home = tempHome();
  const base = tempDir();
  const good = makeFolder(base, 'good');
  const aFile = path.join(base, 'a-file.txt');
  fs.writeFileSync(aFile, 'x');
  const worker = await spawnWorker({ home });
  try {
    const expectRefused = async (body: unknown, status: number, label: string) => {
      const before = readProjectsFile(home);
      const reply = await postJson(worker.port, '/api/projects', body);
      assert.equal(reply.status, status, `${label}: status`);
      assert.equal(typeof (reply.json as { error?: unknown } | null)?.error, 'string', `${label}: JSON error body`);
      assert.equal(readProjectsFile(home), before, `${label}: projects.json must be unchanged`);
    };
    await expectRefused({ path: 'some/relative/folder' }, 400, 'relative path');
    await expectRefused({ path: path.join(base, 'missing') }, 400, 'missing folder');
    await expectRefused({ path: aFile }, 400, 'a file');

    const added = await postJson(worker.port, '/api/projects', { path: good });
    assert.equal(added.status, 201);
    await expectRefused({ path: good }, 409, 'the same folder twice');
    await expectRefused({ path: 'x'.repeat(70 * 1024) }, 413, 'body over 64 KB');

    // Companion: the one accepted add is really listed, so "unchanged" above was not "never written".
    const listed = JSON.parse(readProjectsFile(home) ?? 'null') as { projects: Array<{ id: string }> };
    assert.deepEqual(listed.projects.map((p) => p.id), ['good']);

    const missing = readProjectsFile(home);
    const unknown = await request(worker.port, 'DELETE', '/api/projects/nope');
    assert.equal(unknown.status, 404);
    assert.equal(readProjectsFile(home), missing, 'an unknown id leaves projects.json unchanged');

    const removed = await request(worker.port, 'DELETE', '/api/projects/good');
    assert.equal(removed.status, 204);
    const after = JSON.parse(readProjectsFile(home) ?? 'null') as { projects: unknown[] };
    assert.deepEqual(after.projects, []);
    assert.deepEqual((await request(worker.port, 'GET', '/api/projects')).json, []);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), base);
  }
});

// Only registered projects start runs, so adding one is the consent: the answer says what that lets run.
test('AC8 adding a project answers with a note that builds there run its hooks and MCP servers', async () => {
  const home = tempHome();
  const base = tempDir();
  const folder = makeFolder(base, 'alpha');
  const worker = await spawnWorker({ home });
  try {
    const reply = await postJson(worker.port, '/api/projects', { path: folder });
    assert.equal(reply.status, 201);
    const added = reply.json as Record<string, unknown>;
    assert.deepEqual([added['id'], added['path']], ['alpha', folder]);
    const note = Object.values(added).find((v) => typeof v === 'string' && /hooks/i.test(v) && /\bMCP\b/i.test(v));
    assert.ok(note, `a note names the hooks and MCP servers: ${reply.text}`);
    // Drawing the board runs them with no press at all, which is the person's consent too.
    assert.ok(
      String(added['note']).includes(' Adding a project also lets the worker run the harness scripts in its .claude folder at once, without a press.'),
      `a second sentence names the scripts that run at once: ${reply.text}`,
    );
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), base);
  }
});
