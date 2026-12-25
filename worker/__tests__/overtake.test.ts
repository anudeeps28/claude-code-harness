// A slot that is freed while the scheduler is judging an entry goes to that entry, not to a later one (story
// 6jG5GQHcrpg29Qp2: what a pass waits for must not change the order of Up next).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { features, runProject, startRig, writeTask } from './run-helpers.js';
import {
  blockedFeature, blockerFeature, built, cardSaying, eventually, finish, finishingScript, lookupStandIn, queue, READY, runOf, squashOnMain,
} from './queue-helpers.js';

// The merge lookup of `project` answers "merged" for `branch`, but not before `release`; it says at once of any other.
function heldLookup(project: string, branch: string) {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const script = path.join(dir, 'get-merged-pr.sh');
  const standIn = lookupStandIn(project);
  fs.renameSync(script, path.join(dir, 'answer.sh'));
  const lines = ['#!/bin/bash', 'here="$(dirname "$0")"', 'if [ "$1" = feature/B1-live ]; then',
    '  : > "$here/asked"', '  while [ -f "$here/hold" ]; do sleep 0.05; done', 'fi', 'exec "$here/answer.sh" "$1"', ''];
  fs.writeFileSync(script, lines.join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'hold'), '');
  return {
    // Made once the branch is there, so that the answer names its last commit.
    merged: (): void => standIn.merged(branch),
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

    // The blocker is built and merged now: the next pass over F3 and F4 waits for its lookup while it judges F3.
    blockerFeature(project, 'B1', 'Base feature', true);
    squashOnMain(project);
    lookup.merged();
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
