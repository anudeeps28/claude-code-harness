// No run without an owner: a runs.json the worker cannot read or understand is never written over, and a project is not
// removed under a run of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProjectsFile, request } from './helpers.js';
import type { Reply } from './helpers.js';
import { building, control, gone, HOLDING, running } from './control-helpers.js';
import { post } from './gate-helpers.js';
import { board, cardOf, eventually, queue, runOf } from './queue-helpers.js';
import { startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { isAlive } from './stub.js';

const errorOf = (reply: Reply): string => String((reply.json as { error?: unknown } | null)?.error ?? '');
const runsFile = (rig: Rig): string => path.join(rig.home, 'runs.json');
const warnings = async (rig: Rig): Promise<string> =>
  ((await request(rig.worker.port, 'GET', '/api/board')).json as { warnings: readonly string[] }).warnings.join(' | ');

for (const [name, text] of [['not JSON', '{ "runs": [ '], ['not the agreed shape', '{"runs": 7}']] as const) {
  test(`a runs.json that is ${name} stops starts and saves, is left as it is and is said on the board`, async () => {
    const project = building(['F1', 'F2']);
    const rig = await startRig({ stub: HOLDING, settings: { slots: 1 }, projects: { proj: project } });
    try {
      const [first] = await running(rig, 'F1');
      fs.writeFileSync(runsFile(rig), text);

      assert.match(await warnings(rig), /runs\.json.*stop the worker before you delete it/);
      const approve = await post(rig.worker.port, 'F1', 'approve');
      assert.equal(approve.status, 500, `an approval is refused for the same reason: ${approve.text}`);
      assert.match(errorOf(approve), /runs\.json/);
      const start = await rig.start('proj', 'F2');
      assert.equal(start.status, 500, `a start is refused: ${start.text}`);
      assert.match(errorOf(start), /runs\.json/);
      const stop = await control(rig.worker.port, 'F1', 'stop');
      assert.equal(stop.status, 500, `a control is refused: ${stop.text}`);
      assert.match(errorOf(stop), /runs\.json/);
      assert.equal(rig.stub.runs().length, 1, 'no second program');
      assert.equal(fs.readFileSync(runsFile(rig), 'utf8'), text, 'the file is as it was');

      await rig.worker.stop();
      await gone(first!.pid);
      assert.equal(fs.readFileSync(runsFile(rig), 'utf8'), text, 'the stop of the worker does not write it either');
    } finally {
      await rig.dispose();
    }
  });
}

const STRANGE = { project: 'proj', fid: 'F9', run: 'from-a-newer-worker', control: 'hibernating', extra: { kept: true } };
const entries = (rig: Rig): readonly Record<string, unknown>[] =>
  (JSON.parse(fs.readFileSync(runsFile(rig), 'utf8')) as { runs: Record<string, unknown>[] }).runs;

test('an entry of runs.json this version does not know is kept unchanged and holds a slot', async () => {
  const project = building(['F1', 'F2', 'F9']);
  const rig = await startRig({ stub: HOLDING, settings: { slots: 2 }, projects: { proj: project } });
  try {
    fs.writeFileSync(runsFile(rig), JSON.stringify({ runs: [STRANGE] }));
    await running(rig, 'F1');
    assert.deepEqual(entries(rig).find((e) => e['fid'] === 'F9'), STRANGE, 'kept through a save');
    assert.equal(entries(rig).length, 2);
    assert.match(await warnings(rig), /proj\/F9: runs\.json .*does not understand.*holds a slot/);
    assert.deepEqual((await board(rig.worker.port)).slots, { inUse: 2, total: 2 });

    await queue(rig, 'proj', 'F2');
    const its = await rig.start('proj', 'F9');
    assert.equal(its.status, 409, `its own Feature is not started beside it: ${its.text}`);
    assert.match(errorOf(its), /runs\.json/);
    await eventually(async () => ((await cardOf(rig.worker.port, 'proj', 'F2')).position === 1 ? true : undefined), 'F2 waits');
    assert.equal(runOf(rig, 'F2'), undefined);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('a project is not removed while a run of it is on, and is once it has stopped', async () => {
  const project = building(['F1']);
  const rig = await startRig({ stub: HOLDING, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const [first] = await running(rig, 'F1');
    const before = readProjectsFile(rig.home);
    const refused = await request(port, 'DELETE', '/api/projects/proj');
    assert.equal(refused.status, 409, refused.text);
    assert.match(errorOf(refused), /stop F1 first/);
    assert.equal(readProjectsFile(rig.home), before);
    assert.ok(isAlive(first!.pid), 'the run goes on');

    assert.equal((await control(port, 'F1', 'stop')).status, 202);
    await gone(first!.pid);
    const removed = await eventually(async () => {
      const reply = await request(port, 'DELETE', '/api/projects/proj');
      return reply.status === 409 ? undefined : reply;
    }, 'the project can be removed');
    assert.equal(removed.status, 204, removed.text);
  } finally {
    await rig.dispose();
  }
});
