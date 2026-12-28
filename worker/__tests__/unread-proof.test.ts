// A reading of git that cannot be finished never takes a save away (story 6jG5GQMCRg2xXqGR, review: AC5, AC6).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { cleanup, request, tempDir } from './helpers.js';
import {
  branchOf, branchPrs, feature, gitAt, isolateHome, localWorker, pr, repo, save, settles, shownCard, squash,
} from './proof-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');

// A `git` that cannot say what holds what while the file `deaf` is there. A shell script cannot stand in for git.exe.
const bin = tempDir('worker-git-');
const windows = process.platform === 'win32';
const before = process.env.PATH;
if (!windows) {
  const real = findOnPath(['git'], before ?? '') as string;
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `if [ -f '${bin}/deaf' ]; then case " $* " in *" merge-base "*) exit 128;; esac; fi`,
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  resetGitPathCache();
}
after(() => {
  process.env.PATH = before;
  resetGitPathCache();
  cleanup(bin);
});

// The base has S1's save and one commit on it; the branch leaves before both and has S2's. git cannot walk the base once
// the first of the two is gone, and lists the branches all the same.
function failedLog(): string {
  const folder = repo('log');
  save(folder, BRANCH, 'S2');
  gitAt(folder, ['commit', '-q', '--allow-empty', '-m', 'Work\n\nStory: #S1']);
  const lost = gitAt(folder, ['rev-parse', 'HEAD']);
  gitAt(folder, ['commit', '-q', '--allow-empty', '-m', 'more']);
  fs.rmSync(path.join(folder, '.git', 'objects', lost.slice(0, 2), lost.slice(2)), { force: true });
  assert.throws(() => gitAt(folder, ['log', '--format=%H', 'main']), 'companion: the log of the base fails');
  assert.ok(gitAt(folder, ['log', '--format=%H', BRANCH]), 'companion: the log of the branch does not');
  feature(folder, 'F1', { stories: ['S1', 'S2'], commits: { S1: lost } });
  return folder;
}

// Squash-merged with no story line and the branch gone; the PR's last commit is not in this clone and cannot be fetched.
function headNotHere(): string {
  const folder = repo('squash');
  const head = save(folder, BRANCH, 'S1');
  squash(folder, head);
  gitAt(folder, ['branch', '-q', '-D', BRANCH]);
  branchPrs(folder).set(BRANCH, [pr(41, 'merged', 'b'.repeat(40))]);
  feature(folder, 'F1', { stories: ['S1'], commits: { S1: head } });
  return folder;
}

// No branch of the base's name here: S1 is only marked, S2 is saved on the branch.
function noBase(): string {
  const folder = repo('nobase');
  save(folder, BRANCH, 'S2');
  gitAt(folder, ['branch', '-q', '-m', 'main', 'trunk']);
  feature(folder, 'F1', { stories: ['S1', 'S2'], commits: { S1: 'abcdef0' } });
  return folder;
}

const CASES: ReadonlyArray<readonly [string, () => string, readonly string[]]> = [
  ['a failed log', failedLog, ['S1', 'S2']],
  ['a merged PR whose last commit is not here', headNotHere, ['S1']],
  ['no usable base', noBase, ['S1', 'S2']],
];

for (const [what, make, stories] of CASES) {
  test(`AC5 ${what}: the saves that were found count, and the files decide for the rest`, async (t) => {
    t.mock.method(console, 'warn', () => undefined);
    const folder = make();
    const worker = await localWorker({ proj: folder });
    try {
      await settles(async () => (await shownCard(worker.port, 'proj', 'F1')).stories.map((s) => s.bar), stories.map(() => 'done'), what);
      const reply = await request(worker.port, 'GET', '/api/features/proj/F1');
      assert.equal(reply.status, 200, reply.text);
      const detail = reply.json as { stories: ReadonlyArray<{ sid: string; status: string }> };
      assert.deepEqual(detail.stories.map((s) => [s.sid, s.status]), stories.map((sid) => [sid, 'committed']));
    } finally {
      await worker.dispose();
    }
  });
}

test('AC5 git cannot say whether the branch holds the commit the file names: the files decide', { skip: windows }, async (t) => {
  t.mock.method(console, 'warn', () => undefined);
  const folder = repo('deaf');
  const bare = save(folder, BRANCH, null);
  feature(folder, 'F1', { stories: ['S1'], commits: { S1: bare } });
  const worker = await localWorker({ proj: folder });
  const bars = async () => (await shownCard(worker.port, 'proj', 'F1')).stories.map((s) => s.bar);
  try {
    fs.writeFileSync(path.join(bin, 'deaf'), '');
    await settles(bars, ['done'], 'nothing takes the save away');
  } finally {
    fs.rmSync(path.join(bin, 'deaf'), { force: true });
    await worker.dispose();
  }
});
