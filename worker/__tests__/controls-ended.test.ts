// Pause, Park and a stop of the worker that arrive after the program has ended by itself, while what it left behind is
// still being ended (story 6j2Vj97wM9MgP5PR: AC5). Real processes that ignore SIGTERM, in groups of their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { accepted, building, gone, PARKED_AT_CODE, PAUSED, running, until } from './control-helpers.js';
import { eventually } from './queue-helpers.js';
import { DONE } from './step-helpers.js';
import { isAlive } from './stub.js';
import type { StubConfig } from './stub.js';
import { readRuns } from '../lib/runs-file.js';

const SKIP = process.platform === 'win32' && 'Windows ends the leftovers by force at once, so there is no such moment to press in';
const STUB: StubConfig = { script: [{ claim: true }, { pause: 2000 }, DONE], deep: true, detached: true, stubborn: true };

// A build whose program has just gone and whose two stubborn children are still there.
async function justEnded(run: (rig: Rig, ids: readonly number[]) => Promise<void>): Promise<void> {
  const rig = await startRig({ stub: STUB, projects: { proj: building(['F1']) } });
  try {
    const [build] = await running(rig, 'F1');
    assert.ok(build);
    const deeper = await eventually(() => (rig.stub.deepPids(build.pid).length === 2 ? rig.stub.deepPids(build.pid) : undefined), 'its children start');
    await eventually(() => (isAlive(build.pid) ? undefined : true), 'the program ends by itself');
    await run(rig, [build.pid, ...deeper]);
  } finally {
    await rig.dispose();
  }
}

const saved = (rig: Rig) => readRuns(rig.home).map((r) => [r.state, r.control]);

for (const [action, wanted, status] of [['pause', 'paused', PAUSED], ['park', 'parked', PARKED_AT_CODE]] as const) {
  test(`AC5 ${action} pressed while an ended program's leftovers are ended`, { skip: SKIP }, async () => {
    await justEnded(async (rig, ids) => {
      await accepted(rig.worker.port, 'F1', action);
      await until(rig.worker.port, 'F1', wanted, status);
      await gone(...ids);
      assert.deepEqual(saved(rig), [['ended', wanted]]);
    });
  });
}

test('AC5 a stop of the worker after Pause, while an ended program\'s leftovers are ended', { skip: SKIP }, async () => {
  await justEnded(async (rig, ids) => {
    await accepted(rig.worker.port, 'F1', 'pause');
    await rig.worker.stop();
    assert.deepEqual(saved(rig), [['ended', 'paused']]);
    await gone(...ids);
  });
});

test('AC5 a stop of the worker alone, while an ended program\'s leftovers are ended', { skip: SKIP }, async () => {
  await justEnded(async (rig, ids) => {
    await rig.worker.stop();
    assert.deepEqual(saved(rig), [['ended', undefined]]);
    await gone(...ids);
  });
});
