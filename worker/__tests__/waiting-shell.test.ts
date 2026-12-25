// The last shell command ends after the turn and no new turn starts (story 6j2VjCQ6VxJ3M6gR: AC2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../lib/server.js';
import { cleanup, request, tempHome, useToken } from './helpers.js';
import { runProject } from './run-helpers.js';
import { cardSaying, eventually } from './queue-helpers.js';
import { RUNNING_S1, writeProjectsFile } from './sse.js';
import { aliveOf, makeStub } from './stub.js';
import { backgroundTasks, emit, INIT, result, said, sessionState, STAY } from './turn-helpers.js';

const QUIET_MS = 1500;

test('AC2 the last shell command ends and no turn follows: "Waiting on you" after the quiet wait, input open', async () => {
  const project = runProject('proj', { F1: { story: RUNNING_S1 } });
  const stub = makeStub();
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const text = 'The server is up. What next?';
  const script = [
    ...emit(sessionState('running'), INIT, backgroundTasks('local_bash'), said(text), result(text), sessionState('idle')),
    { gate: 'shell-ends' },
    // Under tasks/, so that the project stays a clean checkout.
    { write: 'tasks/shell-ended', text: '' },
    ...emit(backgroundTasks()),
    STAY,
  ];
  fs.writeFileSync(path.join(stub.dir, 'stub.json'), JSON.stringify({ script }));
  const server = await startServer({ home, port: 0, timings: { waits: { shellMs: 60000, quietMs: QUIET_MS } } });
  try {
    useToken(server.port, home);
    const reply = await request(server.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 202, reply.text);
    const run = await eventually(() => stub.runs()[0], 'F1 is built');
    stub.signal('shell-ends');
    const card = await cardSaying(server.port, 'proj', 'F1', 'Waiting on you');
    const waited = Date.now() - fs.statSync(path.join(project, 'tasks', 'shell-ended')).mtimeMs;
    assert.ok(waited >= QUIET_MS - 100, `only after the quiet wait, not ${waited} ms after the shell ended`);
    assert.equal(card.column, 'needsYou');
    assert.deepEqual(await aliveOf([run.pid]), [run.pid], 'the program is alive');
    assert.equal(stub.inputClosed(run.pid), false, 'its input is not closed');
  } finally {
    await server.close();
    stub.dispose();
    cleanup(path.dirname(home), path.dirname(project));
  }
});
