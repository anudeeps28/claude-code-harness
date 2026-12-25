// What only looks merged is not (story 6jG5GQHcrpg29Qp2: AC7). Each case has a twin that differs in that one thing and is
// Merged. A fork's PR of the same name is left out by get-branch-prs.sh itself: code-platform's tests prove that.
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  branchOf, branchPrs, columnsOf, feature, gitAt, isolateHome, localWorker, mergeCommit, MINUTE, pr, repo, save, settles, squash,
} from './proof-helpers.js';
import type { Pr } from './proof-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');

interface Made {
  // What get-branch-prs.sh lists for the Feature's branch.
  readonly prs?: readonly Pr[];
  readonly stories?: readonly string[];
}

// [the case, what looks merged, its twin]
const CASES: ReadonlyArray<readonly [string, (folder: string) => Made, (folder: string) => Made]> = [
  [
    'a new branch with no commit of its own',
    (folder) => {
      gitAt(folder, ['branch', BRANCH, 'main']);
      return {};
    },
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S1'));
      return {};
    },
  ],
  [
    'an older merged PR of the same branch',
    (folder) => {
      const old = save(folder, BRANCH, null);
      squash(folder, old);
      save(folder, BRANCH, 'S1');
      return { prs: [pr(7, 'merged', old)] };
    },
    (folder) => {
      save(folder, BRANCH, null);
      const tip = save(folder, BRANCH, 'S1');
      squash(folder, tip);
      return { prs: [pr(7, 'merged', tip)] };
    },
  ],
  [
    'a story commit made after the merge',
    (folder) => {
      const head = save(folder, BRANCH, 'S1');
      squash(folder, head, 'Squashed\n\nStory: #S1');
      save(folder, BRANCH, 'S1');
      return { prs: [pr(7, 'merged', head)] };
    },
    (folder) => {
      const head = save(folder, BRANCH, 'S1');
      squash(folder, head, 'Squashed\n\nStory: #S1');
      return { prs: [pr(7, 'merged', head)] };
    },
  ],
  [
    'a fix with no story number made after the merge',
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S1'));
      save(folder, BRANCH, null);
      return {};
    },
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S1'));
      return {};
    },
  ],
  [
    'a PR merged into another branch',
    (folder) => ({ prs: [pr(7, 'merged', save(folder, BRANCH, 'S1'), { base: 'release' })] }),
    (folder) => ({ prs: [pr(7, 'merged', save(folder, BRANCH, 'S1'), { base: 'main' })] }),
  ],
  [
    'a branch that only took main in',
    (folder) => {
      gitAt(folder, ['branch', BRANCH, 'main']);
      fs.writeFileSync(path.join(folder, 'main-only.txt'), 'x\n');
      gitAt(folder, ['add', 'main-only.txt']);
      gitAt(folder, ['commit', '-q', '-m', 'main moves on']);
      gitAt(folder, ['checkout', '-q', BRANCH]);
      gitAt(folder, ['merge', '-q', '--no-ff', '-m', 'merge main', 'main']);
      gitAt(folder, ['checkout', '-q', 'main']);
      return {};
    },
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S1'), Date.now() - 2 * MINUTE);
      fs.writeFileSync(path.join(folder, 'main-only.txt'), 'x\n');
      gitAt(folder, ['add', 'main-only.txt']);
      gitAt(folder, ['commit', '-q', '-m', 'main moves on']);
      gitAt(folder, ['checkout', '-q', BRANCH]);
      gitAt(folder, ['merge', '-q', '--no-ff', '-m', 'merge main', 'main']);
      gitAt(folder, ['checkout', '-q', 'main']);
      return {};
    },
  ],
  [
    'Story: #S1 where the story is S10',
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S1'));
      return { stories: ['S10'] };
    },
    (folder) => {
      mergeCommit(folder, save(folder, BRANCH, 'S10'));
      return { stories: ['S10'] };
    },
  ],
];

test('AC7 what must not read as merged', async (t) => {
  const folders: Record<string, string> = {};
  const expected: Record<string, string> = {};
  const awaited: string[] = [];
  CASES.forEach(([name, looks, twin], i) => {
    for (const [id, make, merged] of [[`case${i}`, looks, false], [`twin${i}`, twin, true]] as const) {
      const folder = repo(id);
      const made = make(folder);
      feature(folder, 'F1', { stories: made.stories ?? ['S1'] });
      branchPrs(folder).set(BRANCH, made.prs ?? []);
      awaited.push(...(made.prs ?? []).map((p) => p.headSha));
      folders[id] = folder;
      expected[`${name}${merged ? ' (twin)' : ''}`] = merged ? 'merged' : 'not merged';
    }
  });
  const worker = await localWorker(folders);
  const file = path.join(worker.home, 'pull-requests.json');
  const read = async () => {
    const columns = await columnsOf(worker.port);
    const rows = CASES.flatMap(([name], i) => [[`case${i}`, name], [`twin${i}`, `${name} (twin)`]] as const);
    const said = rows.map(([id, name]) => [name, ['merged', 'completed'].includes(columns[`${id}/F1`] ?? '') ? 'merged' : 'not merged']);
    // An answer that has not come yet would read as not merged too: every PR listed must be among the kept answers.
    const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    return { said: Object.fromEntries(said) as Record<string, string>, answersNotIn: awaited.filter((sha) => !kept.includes(sha)).length };
  };
  try {
    await settles(read, { said: expected, answersNotIn: 0 }, 'each case and its twin');
    for (const [name, value] of Object.entries(expected)) t.diagnostic(`${name}: ${value}`);
  } finally {
    await worker.dispose();
  }
});
