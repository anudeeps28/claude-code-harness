// What keeps an entry of Up next from starting for as long as the files say so is on its card at every look, also while no
// slot is free (story 6jG5GQRCQP6Hc7H2, AC4: it waits and says for what).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CostlyRefusal } from '../lib/git-update.js';
import type { Runs } from '../lib/runs.js';
import { createScheduler } from '../lib/scheduler.js';
import { stateFile } from './proof-helpers.js';
import { cleanup, tempHome } from './helpers.js';
import { features, runProject, saveFirstRun } from './run-helpers.js';
import { blockerFeature, eventually, queueFile, READY } from './queue-helpers.js';

const edit = (file: string, from: string, to: string): void => {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${path.basename(file)} has "${from}"`);
  fs.writeFileSync(file, text.replace(from, to));
};

const FETCH_FAILED = 'Waiting: main of proj could not be fetched from origin';

// F1 builds and F2 waits: for the only slot, or with a free one, where its start fails on the fetch. The scheduler runs in
// this process, with no program behind it.
function waitingRig(slots: 1 | 2) {
  const project = runProject('proj', features('F1', 'F2'));
  const home = tempHome();
  fs.mkdirSync(home);
  const save = (name: string, value: unknown): void => fs.writeFileSync(path.join(home, name), JSON.stringify(value));
  save('projects.json', { projects: [{ id: 'proj', path: project }] });
  const settings = (more: object = {}): void => save('settings.json', { slots, ...more });
  settings();
  saveFirstRun(home, { project: 'proj', fid: 'F1', run: 'run-F1', pid: process.pid, owner: process.pid, startedBy: Date.now(), state: 'running' });
  const tried: string[] = [];
  const start = async (_project: unknown, fid: string): Promise<string> => {
    tried.push(fid);
    if (slots === 2) throw new CostlyRefusal(FETCH_FAILED);
    return `run-${fid}`;
  };
  const scheduler = createScheduler({ home, runs: { start } as unknown as Runs, changed: () => undefined });
  let looks = 0;
  return {
    project,
    home,
    tried,
    settings,
    // What the card of F2 says once the scheduler has looked at it again: a marker behind it, built in a terminal, leaves
    // the list when a pass gets to it.
    look: async (): Promise<string> => {
      looks += 1;
      const marker = `M${looks}`;
      blockerFeature(project, marker, 'Marker', true);
      save('queue.json', { items: [{ project: 'proj', fid: 'F2' }, { project: 'proj', fid: marker }] });
      if (looks === 1) scheduler.start();
      else scheduler.wake();
      await eventually(() => (queueFile(home).includes(`"${marker}"`) ? undefined : true), `look ${looks} is over`);
      return String(scheduler.list().find((item) => item.fid === 'F2')?.reason);
    },
    dispose: async (): Promise<void> => {
      await scheduler.stop();
      cleanup(path.dirname(home), path.dirname(project));
    },
  };
}

type Waiting = ReturnType<typeof waitingRig>;

const folderOf = (project: string): string => path.dirname(stateFile(project, 'F2'));

const NO_KEY = 'HARNESS_TEST_KEY_THAT_IS_NOT_SET';

const CASES: ReadonlyArray<readonly [name: string, wanted: string, spoil: (rig: Waiting) => void, putRight: (rig: Waiting) => void]> = [
  [
    'its plan is not approved', 'the plan of F2 is not approved yet',
    ({ project }) => edit(stateFile(project, 'F2'), 'plan-approved: yes', 'plan-approved: no'),
    ({ project }) => edit(stateFile(project, 'F2'), 'plan-approved: no', 'plan-approved: yes'),
  ],
  [
    'its files cannot be read', 'the files of F2 cannot be read',
    ({ project }) => fs.renameSync(folderOf(project), path.join(project, 'away')),
    ({ project }) => fs.renameSync(path.join(project, 'away'), folderOf(project)),
  ],
  [
    'commits are switched off', '"allowCommitPush" is off in settings.json: a build commits and pushes, so it cannot start',
    ({ settings }) => settings({ allowCommitPush: false }),
    ({ settings }) => settings(),
  ],
  [
    'the key it names is not there', `the environment variable ${NO_KEY} named by "apiKeyEnv" is not set for the worker`,
    ({ settings }) => settings({ auth: 'apiKeyEnv', apiKeyEnv: NO_KEY }),
    ({ settings }) => settings(),
  ],
];

for (const [name, wanted, spoil, putRight] of CASES) {
  test(`AC4 with every slot taken an entry says at every look that ${name}, until it is put right`, async () => {
    const rig = waitingRig(1);
    try {
      spoil(rig);
      assert.equal(await rig.look(), wanted, 'the first look says why');
      assert.equal(await rig.look(), wanted, 'the second look keeps it');
      assert.equal(await rig.look(), wanted, 'the third look keeps it');
      putRight(rig);
      assert.equal(await rig.look(), READY, 'the look after it was put right says only that it waits for a slot');
      assert.deepEqual(rig.tried, [], 'nothing was started');
    } finally {
      await rig.dispose();
    }
  });

  test(`AC4 an entry held back after a failed start says that ${name} only until it is put right, then why the start failed`, async () => {
    const rig = waitingRig(2);
    try {
      assert.equal(await rig.look(), FETCH_FAILED, 'the start failed on the fetch');
      spoil(rig);
      assert.equal(await rig.look(), wanted, 'the files refuse it now');
      putRight(rig);
      assert.equal(await rig.look(), FETCH_FAILED, 'the look after it was put right says why the start failed');
      assert.deepEqual([...new Set(rig.tried)], ['F2'], 'only F2 was tried');
    } finally {
      await rig.dispose();
    }
  });
}
