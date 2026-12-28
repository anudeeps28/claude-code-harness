// What counts as merged (story 6jG5GQHcrpg29Qp2: AC4). Every expected answer is written out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadFeature } from '../lib/board-files.js';
import { isMerged, proveFeature } from '../lib/proof.js';
import { cleanup } from './helpers.js';
import { branchOf, branchPrs, feature, isolateHome, mergeCommit, pr, repo, save, squash } from './proof-helpers.js';
import type { FeatureSpec, Pr } from './proof-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');
type Way = 'merge commit' | 'squash' | 'two PRs';

interface Case {
  readonly name: string;
  readonly spec?: Partial<FeatureSpec>;
  // The saves of the branch, in order, and how many of them came in.
  readonly saves: readonly string[];
  readonly in: number;
  readonly open?: boolean;
  readonly expected: { readonly merged: boolean; readonly there: readonly string[]; readonly missing: readonly string[]; readonly openPr: number | null };
}

const answer = (merged: boolean, there: readonly string[], missing: readonly string[] = [], openPr: number | null = null) =>
  ({ merged, there, missing, openPr });

const CASES: readonly Case[] = [
  { name: 'all stories in', saves: ['S1', 'S2'], in: 2, expected: answer(true, ['S1', 'S2']) },
  { name: 'one story not in', saves: ['S1', 'S2'], in: 1, expected: answer(false, ['S1'], ['S2']) },
  { name: 'one of the two saves of a story not in', saves: ['S1', 'S2', 'S2'], in: 2, expected: answer(false, ['S1'], ['S2']) },
  { name: 'a story with no save at all', saves: ['S1'], in: 1, expected: answer(false, ['S1'], ['S2']) },
  { name: 'all stories in and an open PR', saves: ['S1', 'S2'], in: 2, open: true, expected: answer(false, ['S1', 'S2'], [], 9) },
  { name: 'a story only in plan.md', spec: { planOnly: ['S3'] }, saves: ['S1', 'S2'], in: 2, expected: answer(false, ['S1', 'S2'], ['S3']) },
  { name: 'a story only in feature-state.md', spec: { stateOnly: ['S3'] }, saves: ['S1', 'S2'], in: 2, expected: answer(false, ['S1', 'S2'], ['S3']) },
  { name: 'a story marked skipped', spec: { stateOnly: ['S3'], skipped: ['S3'] }, saves: ['S1', 'S2'], in: 2, expected: answer(false, ['S1', 'S2'], ['S3']) },
];

// The branch with its saves; the first `in` of them on main by `way`, and the PRs the code platform then lists.
function arrange(way: Way, c: Case): string {
  const folder = repo();
  const shas = c.saves.map((sid) => save(folder, BRANCH, sid));
  const head = shas[c.in - 1] as string;
  const tip = shas[shas.length - 1] as string;
  const prs: Pr[] = [];
  if (way === 'merge commit') mergeCommit(folder, head);
  if (way === 'squash') {
    squash(folder, head);
    prs.push(pr(7, 'merged', head));
  }
  if (way === 'two PRs') {
    const first = shas[0] as string;
    squash(folder, first, 'Squashed 1');
    prs.push(pr(7, 'merged', first));
    if (head !== first) {
      // Its own changes only, as the second PR's squash brings them.
      for (const sha of shas.slice(1, c.in)) squash(folder, sha, 'Squashed 2');
      prs.push(pr(8, 'merged', head));
    }
  }
  if (c.open === true) prs.push(pr(9, 'open', tip));
  const stand = branchPrs(folder);
  stand.set(BRANCH, prs);
  feature(folder, 'F1', { stories: ['S1', 'S2'], ...c.spec });
  return folder;
}

async function judged(folder: string): Promise<Case['expected']> {
  const project = { id: 'proj', path: folder };
  const facts = loadFeature(folder, 'proj', 'F1').value;
  assert.ok(facts, 'the Feature is read');
  const proof = await proveFeature(project, facts);
  return { merged: isMerged(proof), there: [...proof.there].sort(), missing: [...proof.missing].sort(), openPr: proof.openPr };
}

for (const way of ['merge commit', 'squash', 'two PRs'] as const) {
  test(`AC4 every story in, and no PR open: by ${way}`, async () => {
    const cases = way === 'two PRs' ? CASES.filter((c) => c.saves.length > 1) : CASES;
    const found: Record<string, unknown> = {};
    for (const c of cases) {
      const folder = arrange(way, c);
      try {
        found[c.name] = await judged(folder).catch((error: unknown) => String(error));
      } finally {
        cleanup(path.dirname(folder));
      }
    }
    assert.deepEqual(found, Object.fromEntries(cases.map((c) => [c.name, c.expected])));
  });
}
