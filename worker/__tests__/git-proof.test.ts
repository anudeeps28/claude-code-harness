// What only looks merged is not (story 6jG5GQHcrpg29Qp2: AC7). Each case has a twin that differs in that one thing and is
// Merged. A fork's PR of the same name is left out by get-branch-prs.sh itself: code-platform's tests prove that.
// And what counts as a story's save (story 6jG5GQMCRg2xXqGR: AC5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  branchOf, branchPrs, columnsOf, feature, gitAt, isolateHome, localWorker, mergeCommit, MINUTE, pr, repo, save, settles, squash,
} from './proof-helpers.js';
import { cleanup } from './helpers.js';
import { hasOwnFolder, offBase, readRefs, storySaves } from '../lib/readers/git-proof.js';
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

// Each message, and the stories it saves. The ids are parts of one another, and "." stands for itself alone.
const MESSAGES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['one\n\nStory: #S1', ['S1']],
  ['two\n\nStory: #S10', ['S10']],
  ['three\n\nStory: #S.1', ['S.1']],
  ['four\n\nStory: #Sx1', ['Sx1']],
  ['five\n\nStory: #S1 and more', []],
  ['six\n\nsee Story: #S1', []],
  ['seven\n\nStory: #S1, #S10', []],
  ['eight: Story: #S1', []],
];

test("AC5 a save with the story's number, whole line", async () => {
  const folder = repo();
  // Every message once on the branch and once on the base.
  gitAt(folder, ['checkout', '-q', '-b', BRANCH, 'main']);
  for (const [message] of MESSAGES) gitAt(folder, ['commit', '-q', '--allow-empty', '-m', `${message}`]);
  gitAt(folder, ['checkout', '-q', 'main']);
  for (const [message] of MESSAGES) gitAt(folder, ['commit', '-q', '--allow-empty', '-m', `base ${message}`]);
  const tip = (name: string): string => gitAt(folder, ['rev-parse', name]);
  const subjectOf = (sha: string): string => gitAt(folder, ['log', '-1', '--format=%s', sha]);
  const said = (saves: ReadonlyArray<{ sha: string; stories: readonly string[] }> | null) =>
    Object.fromEntries((saves ?? []).filter((s) => s.stories.length > 0).map((s) => [subjectOf(s.sha), [...s.stories]]));
  const expected = (lead: string) => Object.fromEntries(MESSAGES.filter(([, stories]) => stories.length > 0)
    .map(([message, stories]) => [`${lead}${message.split('\n')[0]}`, [...stories]]));
  try {
    const onBase = await storySaves(folder, [tip('main')]);
    const onBranch = await offBase(folder, [tip(BRANCH)], [tip('main')]);
    assert.deepEqual(said(onBase), expected('base '), 'on the base');
    assert.equal(onBranch?.length, MESSAGES.length, 'companion: every commit of the branch was read');
    assert.deepEqual(said(onBranch), expected(''), 'on the branch');
  } finally {
    cleanup(path.dirname(folder));
  }
});

// A name too long for the system is an error that says nothing about the folder. Windows calls such a path missing.
test('AC1 only a folder that is missing is no folder: any other error cannot tell', { skip: process.platform === 'win32' }, async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const folder = repo();
  try {
    const refs = await readRefs(folder);
    assert.ok(refs);
    assert.equal(await hasOwnFolder(folder, refs, null, 'gone'), false, 'companion: a missing folder is none');
    assert.equal(warn.mock.callCount(), 0, 'and nothing is said about it');
    assert.equal(await hasOwnFolder(folder, refs, null, 'x'.repeat(5000)), null);
    assert.equal(warn.mock.calls.filter((c) => String(c.arguments[0]).includes('ENAMETOOLONG')).length, 1, 'logged');
  } finally {
    cleanup(path.dirname(folder));
  }
});
