// A queued Feature that no file or branch traces is asked about before it starts, so that one which was merged by a
// squash is not built a second time. A lookup that says nothing does not hold the start (AC7, AC11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './helpers.js';
import type { Worker } from './helpers.js';
import { branchPrs, pr } from './proof-helpers.js';
import { built, eventually, queue, queueItems } from './queue-helpers.js';
import { features, runProject, startRig } from './run-helpers.js';

const BRANCH = 'feature/F1-live';

// get-branch-prs.sh of `project` answers as `branchPrs` says, but not before `release`.
function held(project: string) {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const script = path.join(dir, 'get-branch-prs.sh');
  const platform = branchPrs(project);
  fs.renameSync(script, path.join(dir, 'answer.sh'));
  const lines = ['#!/bin/bash', 'here="$(dirname "$0")"', ': > "$here/asked"',
    'while [ -f "$here/hold" ]; do sleep 0.05; done', 'exec bash "$here/answer.sh" "$1"', ''];
  fs.writeFileSync(script, lines.join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'hold'), '');
  return {
    platform,
    asked: (): boolean => fs.existsSync(path.join(dir, 'asked')),
    release: (): void => fs.rmSync(path.join(dir, 'hold'), { force: true }),
  };
}

const savedRuns = (home: string): readonly string[] => {
  const file = path.join(home, 'runs.json');
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: { fid: string }[] }).runs.map((r) => r.fid) : [];
};

test('AC7 a queued Feature that nothing traces waits for its first answer, and one merged already is not built', async () => {
  const project = runProject('proj', features('F1'));
  // The merged PR's last commit: on no branch, as after a squash merge that deleted the branch.
  const head = git(project, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Work\n\nStory: #S1']);
  const lookup = held(project);
  lookup.platform.set(BRANCH, [pr(7, 'merged', head)]);
  const rig = await startRig({ projects: { proj: project } });
  let worker: Worker | undefined;
  try {
    // Put into Up next while no worker is on, so that the scheduler's own lookup is the first there is.
    await rig.worker.stop();
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items: [{ project: 'proj', fid: 'F1' }] }));
    worker = await rig.again();
    await eventually(() => (lookup.asked() ? true : undefined), 'the code platform is asked');
    lookup.release();
    const { port } = worker;
    await eventually(async () => ((await queueItems(port)).length === 0 ? true : undefined), 'it leaves Up next');
    assert.deepEqual(savedRuns(rig.home), [], 'it was not built again');
  } finally {
    lookup.release();
    await worker?.stop();
    await rig.dispose();
  }
});

for (const [name, say] of [
  ['a failed lookup', (platform: ReturnType<typeof branchPrs>) => platform.fail(true)],
  ['no code platform', (platform: ReturnType<typeof branchPrs>) => platform.none()],
] as const) {
  test(`AC11 ${name} does not hold the start of a queued Feature`, async () => {
    const project = runProject('proj', features('F1'));
    say(branchPrs(project));
    const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
    try {
      await queue(rig, 'proj', 'F1');
      await built(rig, 'F1');
    } finally {
      await rig.dispose();
    }
  });
}
