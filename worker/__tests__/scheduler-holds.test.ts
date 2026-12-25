// How long a refused start is left alone, and what looking at a folder writes to it (story 6j2VRh5Jr3ChMJM2: AC2, AC6).
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkClean, CostlyRefusal } from '../lib/git-update.js';
import { HttpError } from '../lib/http-json.js';
import type { Runs } from '../lib/runs.js';
import { createScheduler } from '../lib/scheduler.js';
import { cleanup, git, makeFolder, tempDir } from './helpers.js';
import { runProject, writeTask } from './run-helpers.js';

const STEP_MS = 500;
const SECOND = 1000;

// A scheduler on mocked time, whose one entry is refused at every try; `tries` holds the time of each.
async function refusingScheduler(refusal: () => Error) {
  const home = tempDir('worker-hold-home-');
  const project = makeFolder(tempDir('worker-hold-'), 'proj');
  writeTask(project, 'F1');
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'proj', path: project }] }));
  fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items: [{ project: 'proj', fid: 'F1' }] }));
  const tries: number[] = [];
  const start = async (): Promise<never> => {
    tries.push(Date.now());
    throw refusal();
  };
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-23T10:00:00Z') });
  const scheduler = createScheduler({ home, runs: { start } as unknown as Runs, changed: () => undefined });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += STEP_MS) {
      mock.timers.tick(STEP_MS);
      await settle();
    }
  };
  scheduler.start();
  await settle();
  const dispose = async () => {
    await scheduler.stop();
    mock.timers.reset();
    cleanup(home, path.dirname(project));
  };
  return { scheduler, tries, pass, dispose };
}

// The seconds between one try and the next, without the half second a wake is gathered for.
const gaps = (tries: readonly number[]) => tries.slice(1).map((at, index) => Math.floor((at - (tries[index] as number)) / SECOND));

test('AC2 a start that stays refused at no cost is tried ever less often, down to every minute, until the list changes', async () => {
  const rig = await refusingScheduler(() => new HttpError(409, 'refused'));
  try {
    await rig.pass(1220 * SECOND);
    assert.deepEqual(gaps(rig.tries).slice(0, 8), [5, 10, 20, 40, 60, 60, 60, 60]);

    const before = rig.tries.length;
    rig.scheduler.reorder([{ project: 'proj', fid: 'F1' }]);
    await rig.pass(12 * SECOND);
    assert.deepEqual(gaps(rig.tries.slice(before)), [5], 'at once on a list change, and soon again');
  } finally {
    await rig.dispose();
  }
});

test('AC2 a refusal that cost a fetch starts at a minute and backs off to 5 minutes', async () => {
  const rig = await refusingScheduler(() => new CostlyRefusal('could not be fetched'));
  try {
    await rig.pass(1030 * SECOND);
    assert.deepEqual(gaps(rig.tries), [60, 120, 240, 300, 300]);
  } finally {
    await rig.dispose();
  }
});

test('AC6 looking whether a folder is clean writes nothing in it, not even the git index', async () => {
  const folder = runProject('proj');
  try {
    // The same content with another time: a plain `git status` would take the lock and write the index again.
    const past = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(path.join(folder, '.gitignore'), past, past);
    const index = () => fs.readFileSync(path.join(folder, '.git', 'index'));
    const before = index();
    await checkClean({ id: 'proj', path: folder }, 'main');
    assert.deepEqual(index(), before);
    // Companion: such a `git status` does write it.
    git(folder, ['status', '--porcelain']);
    assert.notDeepEqual(index(), before);
  } finally {
    cleanup(path.dirname(folder));
  }
});
