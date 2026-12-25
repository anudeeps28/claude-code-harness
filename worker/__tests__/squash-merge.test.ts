// A squash merge leaves the Feature's commit off the base: the code platform's "merged" answer counts, for the board
// and for the history cleanup, when the merged PR holds the Feature's recorded commits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFeature } from '../lib/board-files.js';
import { askMerged, keepMergedAnswersFor, KEPT_MS } from '../lib/merged-prs.js';
import { platformMerge } from '../lib/history-merged.js';
import { cleanHistory } from '../lib/retention.js';
import { cleanup, git, tempRepoWithBranch } from './helpers.js';
import { cardOf, cardSaying, eventually, lookupStandIn, squashOnMain } from './queue-helpers.js';
import { startRig } from './run-helpers.js';
import { waitFor } from './sse.js';

const BRANCH = 'feature/work';

// A Feature with its PR open, old history, and a commit that never reached main.
function shipped() {
  const { folder, sha } = tempRepoWithBranch({ '.gitignore': 'tasks/\n.claude/\n' }, false);
  const dir = path.join(folder, 'tasks', 'features', 'F1');
  fs.mkdirSync(dir, { recursive: true });
  const state = path.join(dir, 'feature-state.md');
  fs.writeFileSync(state, [
    '# Feature state - F1', '', 'feature: F1', 'title: Squashed', 'plan-approved: yes', 'base: main', `feature-branch: ${BRANCH}`,
    'phase: shipping', 'gate-shown: yes', '', '## Stories', '', `story S1: status=committed title=First story blockers= commit=${sha} attempts=1`, '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'progress.log'), '[harness] ts=2026-12-10T11:00:00Z feature=F1 event=pr-opened phase=shipping detail="PR #212"\n');
  const steps = path.join(dir, 'steps.jsonl');
  fs.writeFileSync(steps, '{}\n');
  const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
  fs.utimesSync(steps, old, old);
  return { folder, sha, state, steps, lookup: lookupStandIn(folder) };
}

const clean = (folder: string) => cleanHistory({ projects: [{ id: 'proj', path: folder }], days: 90, active: () => false });

// A commit on top of `parent` that is on no branch, as a later fix commit of the PR would be.
const commitOn = (folder: string, parent: string): string => git(folder, ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'later']);

test('the cleanup asks the code platform itself, and keeps history unless the answer is "merged"', async () => {
  const open = shipped();
  const failed = shipped();
  failed.lookup.fail(true);
  const merged = shipped();
  merged.lookup.merged(BRANCH, merged.sha);
  // Slow, so that only a cleanup that waits for the answer sees it.
  merged.lookup.slow();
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
  squashOnMain(made.folder);
  made.lookup.merged(BRANCH, made.sha);
  const rig = await startRig({ projects: { proj: made.folder } });
  try {
    await waitFor(() => (fs.existsSync(made.steps) ? undefined : true), 15000, 'the old step file goes at start');
    const card = await cardSaying(rig.worker.port, 'proj', 'F1', /^Merged/);
    assert.equal(card.column, 'completed', 'merged more than a day ago, by the answer');
  } finally {
    await rig.dispose();
  }
});

test('a merged PR with a later commit on top of the Feature’s last one counts', async () => {
  const made = shipped();
  made.lookup.merged(BRANCH, commitOn(made.folder, made.sha));
  try {
    await clean(made.folder);
    assert.equal(fs.existsSync(made.steps), false);
  } finally {
    cleanup(path.dirname(made.folder));
  }
});

const NOT_ITS_OWN: ReadonlyArray<readonly [string, (made: ReturnType<typeof shipped>) => string]> = [
  ['an older PR of the branch, without the Feature’s last commit', (made) => git(made.folder, ['rev-parse', 'main'])],
  ['a PR whose last commit this clone does not have', () => '0123456789012345678901234567890123456789'],
];

for (const [what, headOf] of NOT_ITS_OWN) {
  test(`${what}, is not the Feature's merge: the card stays in In PR and the history stays`, async () => {
    const made = shipped();
    made.lookup.merged(BRANCH, headOf(made));
    const rig = await startRig({ projects: { proj: made.folder } });
    try {
      await eventually(() => (made.lookup.calls().length > 0 ? true : undefined), 'it was asked');
      await clean(made.folder);
      const card = await cardOf(rig.worker.port, 'proj', 'F1');
      assert.deepEqual([card.column, card.status], ['inPr', 'PR #212']);
      assert.equal(fs.existsSync(made.steps), true, 'nothing is deleted');
    } finally {
      await rig.dispose();
    }
  });
}

test('the panel head is a recorded commit too: a PR without it is not the Feature’s merge', async () => {
  const made = shipped();
  const head = commitOn(made.folder, made.sha);
  fs.writeFileSync(made.state, fs.readFileSync(made.state, 'utf8').replace('phase: shipping', `phase: shipping\npanel-head: ${head}`));
  made.lookup.merged(BRANCH, made.sha);
  try {
    await clean(made.folder);
    assert.deepEqual(made.lookup.calls(), [BRANCH], 'companion: it was asked');
    assert.equal(fs.existsSync(made.steps), true);
  } finally {
    cleanup(path.dirname(made.folder));
  }
});

test('after an older PR of the branch answered "merged", the Feature’s later squash merge is seen with no restart', async () => {
  const made = shipped();
  const project = { id: 'proj', path: made.folder };
  const facts = loadFeature(made.folder, 'proj', 'F1').value;
  assert.ok(facts);
  made.lookup.merged(BRANCH, git(made.folder, ['rev-parse', 'main']));
  keepMergedAnswersFor(0);
  try {
    await askMerged(project, BRANCH);
    assert.equal(await platformMerge(facts, project).catch(String), null, 'the older PR is not the Feature’s merge');
    made.lookup.merged(BRANCH, made.sha);
    await askMerged(project, BRANCH);
    assert.deepEqual(await platformMerge(facts, project).catch(String), { at: Date.parse('2026-12-10T10:00:00Z') });
  } finally {
    keepMergedAnswersFor(KEPT_MS);
    cleanup(path.dirname(made.folder));
  }
});
