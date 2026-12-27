// What is merged, and what is asked of the code platform, in the cases the review of story 6jG5GQHcrpg29Qp2 found
// (AC3, AC4, AC8, AC9, AC11). Every expected answer is written out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { waitingFor } from '../lib/blockers.js';
import { loadFeature } from '../lib/board-files.js';
import { buildBoard } from '../lib/board.js';
import { keepPrAnswersIn } from '../lib/branch-prs.js';
import { keepAnswersFor, KEPT_MS } from '../lib/platform-lookup.js';
import { isMerged, proveFeature } from '../lib/proof.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';
import { cleanup, FIXTURE_TIME, tempDir } from './helpers.js';
import { branchOf, branchPrs, DAY, feature, gitAt, isolateHome, mergeCommit, pr, prOpened, repo, save, squash } from './proof-helpers.js';
import { blockedFeature, lookupStandIn } from './queue-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');

const projectOf = (folder: string) => ({ id: 'proj', path: folder });
const done = (folder: string): void => cleanup(path.dirname(folder));
const planOf = (folder: string): string => path.join(folder, 'tasks', 'features', 'F1', 'plan.md');

async function proven(folder: string) {
  const facts = loadFeature(folder, 'proj', 'F1').value;
  assert.ok(facts, 'the Feature is read');
  return proveFeature(projectOf(folder), facts);
}

test('AC4 a commit= left stale by a rebase does not hold back a story that is on main by its Story: line', async () => {
  const folder = repo();
  const old = save(folder, BRANCH, 'S1');
  gitAt(folder, ['checkout', '-q', BRANCH]);
  gitAt(folder, ['commit', '-q', '--amend', '-m', 'Work, rebased\n\nStory: #S1'], Date.now() - 5 * DAY);
  gitAt(folder, ['checkout', '-q', 'main']);
  mergeCommit(folder, BRANCH);
  feature(folder, 'F1', { stories: ['S1'], commits: { S1: old } });
  try {
    assert.throws(() => gitAt(folder, ['merge-base', '--is-ancestor', old, 'main']), 'companion: the named commit is not on main');
    const proof = await proven(folder);
    assert.deepEqual([isMerged(proof), proof.there], [true, ['S1']]);
  } finally {
    done(folder);
  }
});

test('AC4 a story with no save by its line still needs the commit feature-state.md names', async () => {
  const folder = repo();
  const named = save(folder, BRANCH, null);
  feature(folder, 'F1', { stories: ['S1'], commits: { S1: named } });
  try {
    assert.equal(isMerged(await proven(folder)), false, 'not on main yet');
    mergeCommit(folder, named);
    assert.equal(isMerged(await proven(folder)), true);
  } finally {
    done(folder);
  }
});

// Squashed with a message of its own and the branch deleted: nothing in the files or in git says there was a PR.
function squashedAndForgotten(): { folder: string; head: string } {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  squash(folder, head, 'Squashed by hand');
  gitAt(folder, ['branch', '-q', '-D', BRANCH]);
  feature(folder, 'F1', { stories: ['S1'] });
  return { folder, head };
}

test('AC8 an approved Feature with a branch name and no other word of its PR is still asked about', async () => {
  const { folder, head } = squashedAndForgotten();
  branchPrs(folder).set(BRANCH, [pr(7, 'merged', head)]);
  try {
    assert.equal(isMerged(await proven(folder)), true);
  } finally {
    done(folder);
  }
});

test('AC11 such a Feature with no PR listed is asked about again like any other', async () => {
  const { folder, head } = squashedAndForgotten();
  const platform = branchPrs(folder);
  // Every kept answer is old at once, as after 5 minutes.
  keepAnswersFor(0);
  try {
    await proven(folder);
    await proven(folder);
    assert.equal(platform.calls().length, 2, 'an empty list is asked again');
    platform.set(BRANCH, [pr(7, 'merged', head)]);
    assert.equal(isMerged(await proven(folder)), true);
    assert.equal(platform.calls().length, 3);
  } finally {
    keepAnswersFor(KEPT_MS);
    done(folder);
  }
});

// The card after the answer about the branch has come.
async function cardOfF1(folder: string) {
  await proven(folder);
  const board = await buildBoard([projectOf(folder)], { now: new Date(), workerRuns: new Set() });
  const cards = [...Object.values(board.columns).flat(), ...board.completed];
  return { card: cards.find((c) => c.fid === 'F1'), warnings: board.warnings };
}

const FINISHED = 'event=run-finished phase=shipping';
const NO_PR = 'Finished, no PR · it has no task file tasks/issues/F1.md to close';

test('AC9 an old merged PR of a reused branch name does not hide "Finished, no PR"', async () => {
  const folder = repo();
  const old = save(folder, BRANCH, null);
  squash(folder, old);
  save(folder, BRANCH, 'S1');
  feature(folder, 'F1', { stories: ['S1'], log: [FINISHED] });
  branchPrs(folder).set(BRANCH, [pr(7, 'merged', old)]);
  try {
    assert.equal((await cardOfF1(folder)).card?.status, NO_PR);
  } finally {
    done(folder);
  }
});

test('AC9 a merged PR that brought in a story, or that cannot be told, still hides it', async () => {
  // Brought S1 in, S2 did not come.
  const brought = repo();
  const head = save(brought, BRANCH, 'S1');
  squash(brought, head);
  save(brought, BRANCH, 'S2');
  feature(brought, 'F1', { stories: ['S1', 'S2'], log: [FINISHED] });
  branchPrs(brought).set(BRANCH, [pr(7, 'merged', head)]);
  // No story of it has a save or a commit= anywhere: nobody can say what the PR held.
  const untold = repo();
  const bare = save(untold, BRANCH, null);
  squash(untold, bare);
  feature(untold, 'F1', { stories: ['S1'], log: [FINISHED] });
  branchPrs(untold).set(BRANCH, [pr(8, 'merged', bare)]);
  try {
    for (const folder of [brought, untold]) {
      assert.doesNotMatch((await cardOfF1(folder)).card?.status ?? 'no card', /Finished, no PR|no card/);
    }
  } finally {
    done(brought);
    done(untold);
  }
});

test('AC4 a plan.md that is there and cannot be read: never merged, frees nobody, and the board says so', async () => {
  const folder = repo();
  mergeCommit(folder, save(folder, BRANCH, 'S1'));
  feature(folder, 'F1', { stories: ['S1'] });
  blockedFeature(folder, 'F9', ['F1']);
  const waits = () => waitingFor(projectOf(folder), 'F9', readTrackerItems(folder));
  try {
    fs.rmSync(planOf(folder));
    assert.equal(isMerged(await proven(folder)), true, 'companion: with no plan.md at all it is merged');
    assert.match(String(await waits()), /^Starts after Feature F1 is /, 'merged is not enough without the Yes');
    // A folder where the file should be: it cannot be read on any system.
    fs.mkdirSync(planOf(folder));
    assert.equal(isMerged(await proven(folder)), false);
    assert.match(String(await waits()), /plan\.md cannot be read/);
    const { card, warnings } = await cardOfF1(folder);
    assert.notEqual(card?.lane, 'merged');
    assert.deepEqual(warnings.filter((w) => w.includes('F1/plan.md')), ['proj: tasks/features/F1/plan.md cannot be read (not a file)']);
  } finally {
    done(folder);
  }
});

test('AC4 a story heading inside a code fence of plan.md is no story, and an unclosed fence hides none', async () => {
  const folder = repo();
  mergeCommit(folder, save(folder, BRANCH, 'S1'));
  feature(folder, 'F1', { stories: ['S1'] });
  const plan = fs.readFileSync(planOf(folder), 'utf8');
  const fenced = ['````md', '```', '## Story #S7', '```', '````', '~~~', '## Story #S8', '~~~', '  ```', '## Story #S9', '  ```', ''];
  try {
    fs.writeFileSync(planOf(folder), `${plan}\n${fenced.join('\n')}\n`);
    assert.deepEqual((await proven(folder)).stories, ['S1']);
    // A real story must not go missing behind a fence that is never closed.
    fs.writeFileSync(planOf(folder), `${plan}\n\`\`\`\n## Story #S2\n`);
    const proof = await proven(folder);
    assert.deepEqual([proof.stories, isMerged(proof)], [['S1', 'S2'], false]);
  } finally {
    done(folder);
  }
});

test('AC3 a PR that comes without a last commit does not lose the others; a merged one proves nothing', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  squash(folder, head);
  feature(folder, 'F1', { stories: ['S1'], log: [prOpened(41)] });
  const platform = branchPrs(folder);
  const home = tempDir('worker-home-');
  keepPrAnswersIn(home);
  keepAnswersFor(0);
  try {
    platform.set(BRANCH, [{ ...pr(41, 'open', head), headSha: null }, { ...pr(40, 'closed', head), headSha: undefined }]);
    assert.equal((await proven(folder)).openPr, 41);
    platform.set(BRANCH, [{ ...pr(42, 'merged', head), headSha: null }]);
    const proof = await proven(folder);
    assert.deepEqual([proof.openPr, isMerged(proof), proof.there, proof.unknown], [null, false, [], ['S1']]);
  } finally {
    keepAnswersFor(KEPT_MS);
    keepPrAnswersIn(null);
    cleanup(home);
    done(folder);
  }
});

// Squash subjects that say PR 7 went into main, and ones that do not.
const SAYS_7 = ['Work (#7)', 'Merge pull request #7 from o/branch', 'Merged PR 7: work'];
const SAYS_OTHER = ['Squashed work', 'Work (#77)', 'Merge pull request #17 from o/branch', 'Merged PR 77: work', 'Fix (#7) later'];

test('AC7 with only get-merged-pr.sh a PR counts only where git shows that it went into the base', async () => {
  const found: Record<string, unknown> = {};
  for (const subject of [...SAYS_7, ...SAYS_OTHER, 'its last commit is on main']) {
    const folder = repo();
    const head = save(folder, BRANCH, 'S1');
    if (subject === 'its last commit is on main') mergeCommit(folder, head);
    // Dated as the stand-in's `mergedAt`.
    else squash(folder, head, subject, Date.parse(FIXTURE_TIME));
    feature(folder, 'F1', { stories: ['S1'] });
    lookupStandIn(folder).merged(BRANCH, head);
    const proof = await proven(folder);
    found[subject] = [isMerged(proof), proof.unknown];
    done(folder);
  }
  const expected = [
    ...[...SAYS_7, 'its last commit is on main'].map((subject) => [subject, [true, []]] as const),
    ...SAYS_OTHER.map((subject) => [subject, [false, ['S1']]] as const),
  ];
  assert.deepEqual(found, Object.fromEntries(expected));
});

test('AC7 a commit that names the PR number counts only when it was made at the time of the merge', async () => {
  // lookupStandIn says that PR 7 was merged at 2026-12-10T10:00:00Z.
  const merge = Date.parse('2026-12-10T10:00:00Z');
  const minutes: Record<string, number> = { '30 days before': -30 * 24 * 60, '11 before': -11, '9 before': -9, '9 after': 9, '11 after': 11 };
  const found: Record<string, unknown> = {};
  for (const [name, apart] of Object.entries(minutes)) {
    const folder = repo();
    const head = save(folder, BRANCH, 'S1');
    squash(folder, head, 'Cleanup (#7)', merge + apart * 60 * 1000);
    feature(folder, 'F1', { stories: ['S1'] });
    lookupStandIn(folder).merged(BRANCH, head);
    const proof = await proven(folder);
    found[name] = [isMerged(proof), proof.unknown];
    done(folder);
  }
  const no = [false, ['S1']];
  const yes = [true, []];
  assert.deepEqual(found, { '30 days before': no, '11 before': no, '9 before': yes, '9 after': yes, '11 after': no });
});

test('AC7 a PR whose time of merge cannot be read is proven by no commit that names it', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  squash(folder, head, 'Work (#7)');
  feature(folder, 'F1', { stories: ['S1'] });
  lookupStandIn(folder);
  const script = path.join(folder, '.claude', 'code-platform', 'active', 'get-merged-pr.sh');
  const answer = `[{"number":7,"headSha":"${head}","mergedAt":"soon"}]`;
  fs.writeFileSync(script, `#!/bin/bash\necho '${answer}'\n`, { mode: 0o755 });
  try {
    const proof = await proven(folder);
    assert.deepEqual([isMerged(proof), proof.unknown], [false, ['S1']]);
  } finally {
    done(folder);
  }
});
