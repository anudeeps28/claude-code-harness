import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Board } from '../lib/board.js';
import { cleanup, copyFixture, postJson, request, spawnWorker, tempHome } from './helpers.js';

async function readBoard(port: number): Promise<Board> {
  const reply = await request(port, 'GET', '/api/board');
  assert.equal(reply.status, 200, `GET /api/board: ${reply.text}`);
  return reply.json as Board;
}

test('an edited tasks/issues item changes the board on the next read (AC1)', async () => {
  const home = tempHome();
  const project = copyFixture('tracker-edit', 'tracked');
  const issue = path.join(project, 'tasks', 'issues', '19.md');
  const worker = await spawnWorker({ home });
  try {
    const added = await postJson(worker.port, '/api/projects', { path: project });
    assert.equal(added.status, 201, added.text);

    const before = await readBoard(worker.port);
    assert.deepEqual(before.columns.upNext.map((c) => [c.fid, c.title]), [['19', 'A story']]);

    // Rewrite the title in the file: the next read shows it (nothing is cached).
    fs.writeFileSync(issue, fs.readFileSync(issue, 'utf8').replace('title: A story', 'title: Renamed'));
    const renamed = await readBoard(worker.port);
    assert.deepEqual(renamed.columns.upNext.map((c) => [c.fid, c.title]), [['19', 'Renamed']]);

    // Close it: it leaves the board.
    fs.writeFileSync(issue, fs.readFileSync(issue, 'utf8').replace('state: open', 'state: closed'));
    const closed = await readBoard(worker.port);
    assert.deepEqual(closed.columns.upNext, []);
    assert.equal(closed.counts.upNext, 0);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(project));
  }
});
