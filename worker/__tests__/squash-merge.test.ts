// A squash merge leaves the Feature's commit off the base: the code platform's "merged" answer counts, for the board
// and for the history cleanup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanHistory } from '../lib/retention.js';
import { cleanup, tempRepoWithBranch } from './helpers.js';
import { cardSaying, lookupStandIn } from './queue-helpers.js';
import { startRig } from './run-helpers.js';
import { waitFor } from './sse.js';

const BRANCH = 'feature/work';

// A Feature with its PR open, old history, and a commit that never reached main.
function shipped() {
  const { folder, sha } = tempRepoWithBranch({ '.gitignore': 'tasks/\n.claude/\n' }, false);
  const dir = path.join(folder, 'tasks', 'features', 'F1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'feature-state.md'), [
    '# Feature state - F1', '', 'feature: F1', 'title: Squashed', 'plan-approved: yes', 'base: main', `feature-branch: ${BRANCH}`,
    'phase: shipping', 'gate-shown: yes', '', '## Stories', '', `story S1: status=committed title=First story blockers= commit=${sha} attempts=1`, '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'progress.log'), '[harness] ts=2026-12-10T11:00:00Z feature=F1 event=pr-opened phase=shipping detail="PR #212"\n');
  const steps = path.join(dir, 'steps.jsonl');
  fs.writeFileSync(steps, '{}\n');
  const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
  fs.utimesSync(steps, old, old);
  return { folder, steps, lookup: lookupStandIn(folder) };
}

const clean = (folder: string) => cleanHistory({ projects: [{ id: 'proj', path: folder }], days: 90, active: () => false });

test('the cleanup asks the code platform itself, and keeps history unless the answer is "merged"', async () => {
  const open = shipped();
  const failed = shipped();
  failed.lookup.fail(true);
  const merged = shipped();
  merged.lookup.merged(BRANCH);
  try {
    for (const made of [open, failed, merged]) await clean(made.folder);
    assert.deepEqual(open.lookup.calls(), [BRANCH], 'companion: it was asked');
    assert.equal(fs.existsSync(open.steps), true, 'an open PR keeps the history');
    assert.equal(fs.existsSync(failed.steps), true, 'a failed lookup keeps the history');
    assert.equal(fs.existsSync(merged.steps), false, 'a squash merge lets it go');
  } finally {
    cleanup(...[open, failed, merged].map((made) => path.dirname(made.folder)));
  }
});

test('a worker that has just started shows the squash merge and cleans up', async () => {
  const made = shipped();
  made.lookup.merged(BRANCH);
  const rig = await startRig({ projects: { proj: made.folder } });
  try {
    await waitFor(() => (fs.existsSync(made.steps) ? undefined : true), 15000, 'the old step file goes at start');
    const card = await cardSaying(rig.worker.port, 'proj', 'F1', /^Merged/);
    assert.equal(card.column, 'completed', 'merged more than a day ago, by the answer');
  } finally {
    await rig.dispose();
  }
});
