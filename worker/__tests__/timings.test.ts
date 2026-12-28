// What the worker does on its own after a while, with the waits made short (story 6j2VRh5Jr3ChMJM2: AC2, AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../lib/server.js';
import type { Timings } from '../lib/server.js';
import { cleanup, request, tempHome, useToken } from './helpers.js';
import { runProject } from './run-helpers.js';
import { blockedFeature, blockerFeature, cardSaying, eventually, lookupStandIn, squashOnMain } from './queue-helpers.js';
import { sayYes } from './finished-helpers.js';
import { writeProjectsFile } from './sse.js';
import { DONE } from './step-helpers.js';
import { makeStub } from './stub.js';
import type { StubConfig } from './stub.js';

// A worker in this process, the only way to shorten its waits.
async function inProcess(project: string, config: StubConfig, timings: Timings) {
  const stub = makeStub(config);
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const server = await startServer({ home, port: 0, timings });
  useToken(server.port, home);
  const told = (fid: string) => stub.runs().find((r) => stub.stdin(r).includes(`/implement --resume ${fid}"`));
  return {
    stub,
    port: server.port,
    start: async (fid: string) => {
      const reply = await request(server.port, 'POST', `/api/features/proj/${fid}/start`);
      assert.equal(reply.status, 202, reply.text);
    },
    built: (fid: string) => eventually(() => told(fid), `a build of ${fid} is started`),
    dispose: async () => {
      await server.close();
      stub.dispose();
      cleanup(path.dirname(home), path.dirname(project));
    },
  };
}

test('AC3 the timer alone picks up a merge: no restart and no change of the list', async () => {
  const project = runProject('proj', { F1: {}, S1: {} });
  blockerFeature(project, 'B1', 'Base feature', true);
  blockedFeature(project, 'F1', ['B1']);
  const lookup = lookupStandIn(project);
  const worker = await inProcess(project, { hold: true }, { mergeKeptMs: 500, tickMs: 700 });
  try {
    await worker.start('F1');
    // Behind it: once S1 builds, the answer "not merged" has been had for F1.
    await worker.start('S1');
    await worker.built('S1');
    await cardSaying(worker.port, 'proj', 'F1', 'Starts after Base feature is merged');
    // Outside tasks/, so no watcher tells of it.
    squashOnMain(project);
    lookup.merged('feature/B1-live');
    const asked = lookup.calls().length;
    await eventually(() => (lookup.calls().length > asked ? true : undefined), 'the timer alone asks again');
    await sayYes(worker.port, 'B1');
    await worker.built('F1');
  } finally {
    await worker.dispose();
  }
});

test('AC2 after a PR a leftover shell is waited for only briefly, and otherwise as long as usual', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  const shell = { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't0', task_type: 'local_bash' }] };
  const opened = '[harness] ts=2026-12-23T10:00:00Z feature=F2 event=pr-opened phase=shipping detail="PR #1"\n';
  // F1 ends its turn with the shell running and nothing written; F2 the same, after its PR.
  const script = [{ emit: { type: 'system', subtype: 'init' } }, { emit: shell }, { gate: 'turn-$FID' }, DONE];
  const worker = await inProcess(project, { script, hold: true }, { waits: { shellMs: 600000, quietMs: 500 } });
  try {
    await worker.start('F1');
    const first = await worker.built('F1');
    worker.stub.signal('turn-F1');
    await worker.start('F2');
    const second = await worker.built('F2');
    fs.appendFileSync(path.join(project, 'tasks', 'features', 'F2', 'progress.log'), opened);
    worker.stub.signal('turn-F2');
    await eventually(() => (worker.stub.inputClosed(second.pid) ? true : undefined), 'the run with a PR has its input closed');
    assert.equal(worker.stub.inputClosed(first.pid), false, 'the run without one is still waited for');
  } finally {
    await worker.dispose();
  }
});
