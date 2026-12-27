// A slot that is freed while the scheduler is judging an entry goes to that entry, not to a later one (story
// 6jG5GQHcrpg29Qp2: what a pass waits for must not change the order of Up next), and neither does an entry whose blocker is
// finished in the middle of a pass lose its turn (story 6jG5GQRCQP6Hc7H2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { waitingFor, waitingNow } from '../lib/blockers.js';
import { keepFinishedIn, saveAnswer } from '../lib/finished-file.js';
import { HttpError } from '../lib/http-json.js';
import { lastProof } from '../lib/proof.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';
import { readSavedRuns } from '../lib/runs-file.js';
import type { Runs, StartFrom } from '../lib/runs.js';
import { createScheduler } from '../lib/scheduler.js';
import { closeTask, mergedFeature } from './finished-helpers.js';
import { cleanup, git, tempHome } from './helpers.js';
import { branchOf, branchPrs, stateFile } from './proof-helpers.js';
import { features, runProject, saveFirstRun, startRig, writeTask } from './run-helpers.js';
import {
  blockedFeature, blockerFeature, built, cardSaying, eventually, finish, finishingScript, lookupStandIn, queue, queueFile, READY, runOf,
} from './queue-helpers.js';

// The merge lookup of `project` answers "merged" for `branch`, but not before `release`; it says at once of any other.
function heldLookup(project: string, branch: string) {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const script = path.join(dir, 'get-merged-pr.sh');
  lookupStandIn(project);
  fs.renameSync(script, path.join(dir, 'answer.sh'));
  const lines = ['#!/bin/bash', 'here="$(dirname "$0")"', `if [ "$1" = ${branch} ]; then`,
    '  : > "$here/asked"', '  while [ -f "$here/hold" ]; do sleep 0.05; done', 'fi', 'exec "$here/answer.sh" "$1"', ''];
  fs.writeFileSync(script, lines.join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'hold'), '');
  return {
    asked: (): boolean => fs.existsSync(path.join(dir, 'asked')),
    release: (): void => fs.rmSync(path.join(dir, 'hold'), { force: true }),
  };
}

const endedRun = (home: string, fid: string): true | undefined => {
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'runs.json'), 'utf8')) as { runs: { fid: string; state: string }[] };
  return saved.runs.some((run) => run.fid === fid && run.state === 'ended') ? true : undefined;
};

test('a slot freed while an entry is being judged does not go to the entry behind it', async () => {
  const project = runProject('proj', features('F1', 'F4'));
  blockedFeature(project, 'F3', ['B1']);
  writeTask(project, 'B1', 'Base feature');
  const lookup = heldLookup(project, 'feature/B1-live');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await queue(rig, 'proj', 'F3');
    await queue(rig, 'proj', 'F4');
    await cardSaying(rig.worker.port, 'proj', 'F4', READY);

    // The blocker is built and finished now: the next pass over F3 and F4 waits for its lookup while it judges F3.
    // A merge alone frees nobody now, so it is finished with no PR: its task is closed.
    blockerFeature(project, 'B1', 'Base feature', false);
    closeTask(project, 'B1');
    await eventually(() => (lookup.asked() ? true : undefined), 'the scheduler asks about the blocker');
    finish(rig, 'F1');
    await eventually(() => endedRun(rig.home, 'F1'), 'the build of F1 has ended');
    lookup.release();

    const next = await eventually(
      () => (runOf(rig, 'F3') !== undefined ? 'F3' : runOf(rig, 'F4') !== undefined ? 'F4' : undefined),
      'a build takes the free slot',
    );
    assert.equal(next, 'F3', 'the first of Up next takes the freed slot');
    assert.equal(runOf(rig, 'F4'), undefined);
  } finally {
    lookup.release();
    await rig.dispose();
  }
});

// Up next is F2, then F3, with one slot. F2 waits for `blockers`; F3 waits for B3, which is finished, but its lookup is
// held: once it is asked, the pass is done with F2 and has not decided about F3. The scheduler runs in this process, so
// nothing else asks and nothing else wakes it. M, built in a terminal, is last: it leaves the list once a pass has looked at
// F2 and F3 and gets to it. `starting` runs as a start is being prepared.
function twoInLine(blockers: readonly string[], starting: (project: string, fid: string) => void = () => undefined) {
  const project = runProject('proj', {});
  blockedFeature(project, 'F2', blockers);
  blockedFeature(project, 'F3', ['B3']);
  blockerFeature(project, 'B3', 'Third base', false);
  closeTask(project, 'B3');
  blockerFeature(project, 'M', 'Marker', true);
  const lookup = heldLookup(project, 'feature/B3-live');
  const home = tempHome();
  fs.mkdirSync(home);
  const save = (name: string, value: unknown): void => fs.writeFileSync(path.join(home, name), JSON.stringify(value));
  save('projects.json', { projects: [{ id: 'proj', path: project }] });
  save('settings.json', { slots: 1 });
  save('queue.json', { items: [{ project: 'proj', fid: 'F2' }, { project: 'proj', fid: 'F3' }, { project: 'proj', fid: 'M' }] });
  keepFinishedIn(home);
  const started: string[] = [];
  // Stands in for the program only: what the scheduler asks for just before it is on is asked, and the run takes the slot.
  const start = async (_project: unknown, fid: string, from: StartFrom): Promise<string> => {
    // As the real one does.
    if (fs.readFileSync(stateFile(project, fid), 'utf8').includes('plan-approved: no')) throw new HttpError(409, 'not approved');
    starting(project, fid);
    await from.prepare();
    assert.ok(from.room(readSavedRuns(home)), `${fid} has a slot`);
    saveFirstRun(home, { project: 'proj', fid, run: `run-${fid}`, pid: process.pid, owner: process.pid, startedBy: Date.now(), state: 'running' });
    started.push(fid);
    return `run-${fid}`;
  };
  const scheduler = createScheduler({ home, runs: { start } as unknown as Runs, changed: () => undefined });
  const listed = (): readonly string[] => (JSON.parse(queueFile(home)) as { items: { fid: string }[] }).items.map((item) => item.fid);
  return {
    project,
    home,
    listed,
    passedF2: async (): Promise<void> => {
      scheduler.start();
      await eventually(() => (lookup.asked() ? true : undefined), 'the pass is done with F2 and judges F3');
      assert.deepEqual(started, [], 'nothing has started yet');
    },
    release: lookup.release,
    // Every Feature that a program was started for, once a pass has looked at the whole list.
    started: async (): Promise<readonly string[]> => {
      await eventually(() => (listed().includes('M') ? undefined : true), 'a pass gets to the end of the list');
      return started;
    },
    dispose: async (): Promise<void> => {
      lookup.release();
      await scheduler.stop();
      keepFinishedIn(null);
      cleanup(path.dirname(home), path.dirname(project));
    },
  };
}

type Line = ReturnType<typeof twoInLine>;

// The person's Yes for a Feature of one story that is merged.
function yesFor({ home, project }: Line, fid: string, sid: string): void {
  const tips = [git(project, ['rev-parse', branchOf(fid)])];
  saveAnswer(home, { project, fid, answer: 'yes', at: Date.now(), stories: [sid], leftOut: [], tips, pr: 0 });
}

test('AC4 the first in line starts when the Yes for its blocker comes after the pass has looked at it', async () => {
  const line = twoInLine(['B1']);
  try {
    mergedFeature(line.project, 'B1', 'Base feature', ['one-1']);
    await line.passedF2();
    yesFor(line, 'B1', 'one-1');
    line.release();
    assert.deepEqual(await line.started(), ['F2'], 'F2 started, F3 did not');
    assert.deepEqual(line.listed(), ['F3'], 'F3 waits for the next slot');
  } finally {
    await line.dispose();
  }
});

test('AC4 the first in line starts when the task of its blocker is closed after the pass has looked at it', async () => {
  const line = twoInLine(['B1']);
  try {
    blockerFeature(line.project, 'B1', 'Base feature', false);
    await line.passedF2();
    closeTask(line.project, 'B1');
    line.release();
    assert.deepEqual(await line.started(), ['F2'], 'F2 started, F3 did not');
    assert.deepEqual(line.listed(), ['F3'], 'F3 waits for the next slot');
  } finally {
    await line.dispose();
  }
});

test('AC4 the first in line starts when its blocker is finished while the start of the next one is being prepared', async () => {
  let closed = false;
  const line = twoInLine(['B1'], (project, fid) => {
    if (fid !== 'F3' || closed) return;
    closed = true;
    closeTask(project, 'B1');
  });
  try {
    blockerFeature(line.project, 'B1', 'Base feature', false);
    await line.passedF2();
    line.release();
    assert.deepEqual(await line.started(), ['F2'], 'F2 started, F3 did not');
    assert.ok(closed, 'the start of F3 was under way');
    assert.deepEqual(line.listed(), ['F3'], 'F3 waits for the next slot');
  } finally {
    await line.dispose();
  }
});

test('AC4 the next one starts when the first in line is still held by another blocker', async () => {
  const line = twoInLine(['B1', 'B2']);
  try {
    mergedFeature(line.project, 'B1', 'Base feature', ['one-1']);
    // By its files alone B2 looks finished, as its task is closed; git shows its work on main, with no Yes for it.
    mergedFeature(line.project, 'B2', 'Second base', ['two-1']);
    closeTask(line.project, 'B2');
    await line.passedF2();
    const second = { id: 'proj', path: line.project };
    assert.equal(lastProof(second, 'B2'), undefined, 'nobody has looked at B2 yet');
    yesFor(line, 'B1', 'one-1');
    line.release();
    assert.deepEqual(await line.started(), ['F3'], 'F3 started, F2 did not');
    assert.deepEqual(lastProof(second, 'B2')?.there, ['two-1'], 'F2 was looked at again first');
    assert.deepEqual(line.listed(), ['F2'], 'F2 keeps its place');
  } finally {
    await line.dispose();
  }
});

test('AC4 the first in line starts when its plan is approved after the pass has looked at it', async () => {
  const line = twoInLine([]);
  const state = stateFile(line.project, 'F2');
  const approved = fs.readFileSync(state, 'utf8');
  try {
    fs.writeFileSync(state, approved.replace('plan-approved: yes', 'plan-approved: no'));
    await line.passedF2();
    fs.writeFileSync(state, approved);
    line.release();
    assert.deepEqual(await line.started(), ['F2'], 'F2 started, F3 did not');
    assert.deepEqual(line.listed(), ['F3'], 'F3 waits for the next slot');
  } finally {
    await line.dispose();
  }
});

// A pass is repeated when an entry that waited is free by what is known: if the two ways to ask could differ while nothing
// changes, it would be repeated without end. By its files alone B1 is finished, as its task is closed.
for (const [name, set] of [['fails', (platform) => platform.fail(true)], ['has no platform to ask', (platform) => platform.none()]] satisfies
  ReadonlyArray<readonly [string, (platform: ReturnType<typeof branchPrs>) => void]>) {
  test(`what a blocker is known to be stays what the lookup left when it ${name}`, async () => {
    const folder = runProject('proj', {});
    const project = { id: 'proj', path: folder };
    try {
      set(branchPrs(folder));
      blockedFeature(folder, 'F2', ['B1']);
      mergedFeature(folder, 'B1', 'Base feature', ['one-1']);
      closeTask(folder, 'B1');
      const items = readTrackerItems(folder);
      assert.equal(waitingNow(project, 'F2', items), null, 'before any lookup, as after a restart, the files free it');
      for (const look of [1, 2]) {
        const held = await waitingFor(project, 'F2', items);
        assert.match(String(held), /^Starts after Base feature is /, `look ${look} holds it`);
        assert.equal(waitingNow(project, 'F2', items), held, `after look ${look} both say the same`);
      }
    } finally {
      cleanup(path.dirname(folder));
    }
  });
}
