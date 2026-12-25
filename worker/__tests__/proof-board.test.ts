// Merged and In PR come from git and the code platform (story 6jG5GQHcrpg29Qp2: AC1, AC2, AC5, AC6, AC8, AC11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, makeFolder, spawnWorker, tempDir, tempHome } from './helpers.js';
import {
  branchOf, branchPrs, columnsOf, DAY, feature, gitAt, isolateHome, localWorker, mergeCommit, MINUTE, pr, prOpened, repo, save,
  settles, shownBoard, shownCard, squash, stateFile,
} from './proof-helpers.js';
import { openEvents, waitFor, writeProjectsFile } from './sse.js';

isolateHome();

const BRANCH = branchOf('F1');
const KEPT = 300;

// Each brings the branch's one save to main at `when`.
const WAYS: Readonly<Record<string, (folder: string, head: string, when: number) => void>> = {
  mergeCommit: (folder, head, when) => mergeCommit(folder, head, when),
  fastForward: (folder, head) => void gitAt(folder, ['merge', '-q', '--ff-only', head]),
  // Only origin/main has it: the local main is behind.
  onOrigin: (folder, head, when) => {
    gitAt(folder, ['checkout', '-q', '-b', 'remote-main', 'main']);
    mergeCommit(folder, head, when);
    gitAt(folder, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    gitAt(folder, ['checkout', '-q', 'main']);
    gitAt(folder, ['branch', '-q', '-D', 'remote-main']);
  },
  squash: (folder, head, when) => {
    squash(folder, head, 'Squashed work', when);
    branchPrs(folder).set(BRANCH, [pr(7, 'merged', head, { mergedAt: when })]);
  },
};

test('AC1 work on main is Merged, by git or by GitHub, and Completed after a day', async () => {
  const folders: Record<string, string> = {};
  const expected: Record<string, string> = {};
  for (const [way, bring] of Object.entries(WAYS)) {
    for (const [age, when, column] of [['new', Date.now() - MINUTE, 'merged'], ['old', Date.now() - 2 * DAY, 'completed']] as const) {
      const id = `${way}-${age}`;
      const folder = repo(id);
      // A fast-forward keeps the save's own date; the others are dated by what brings it in.
      const head = save(folder, BRANCH, 'S1', way === 'fastForward' ? when : Date.now() - 10 * DAY);
      bring(folder, head, when);
      feature(folder, 'F1', { stories: ['S1'] });
      const state = fs.readFileSync(stateFile(folder, 'F1'), 'utf8');
      assert.match(state, /story S1: status=pending/, 'companion: the files say nothing is done');
      assert.doesNotMatch(fs.readFileSync(path.join(path.dirname(stateFile(folder, 'F1')), 'progress.log'), 'utf8'), /pr-opened|run-finished/);
      folders[id] = folder;
      expected[`${id}/F1`] = column;
    }
  }
  const worker = await localWorker(folders);
  try {
    await settles(() => columnsOf(worker.port), expected, 'each way in');
  } finally {
    await worker.dispose();
  }
});

interface Frame {
  readonly fid: string;
  readonly column: string;
  readonly card: { readonly status: string };
}

test('AC2 an open pull request is In PR with no line in the log, and says so once it is closed without a merge', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  feature(folder, 'F1', { stories: ['S1'] });
  const platform = branchPrs(folder);
  const worker = await localWorker({ proj: folder }, KEPT);
  const client = await openEvents(worker.port);
  // Each board asked for lets the code platform be asked again.
  const look = () => shownCard(worker.port, 'proj', 'F1');
  try {
    assert.notEqual((await look()).column, 'inPr', 'companion: no PR yet');
    platform.set(BRANCH, [pr(41, 'open', head)]);
    await settles(async () => {
      const { column, status, lane } = await look();
      return [column, status, lane];
    }, ['inPr', 'PR #41', 'inPr'], 'In PR');
    const frame = await waitFor(
      () => client.parser.frames.find((f) => f.event === 'feature' && (f.data as Frame).column === 'inPr'),
      5000,
      'an "event: feature" for the card in In PR, with no reload',
    );
    assert.deepEqual([(frame.data as Frame).fid, (frame.data as Frame).card.status], ['F1', 'PR #41']);

    platform.set(BRANCH, [pr(41, 'closed', head)]);
    await settles(async () => {
      const card = await look();
      return { inPr: card.column === 'inPr', said: `${card.status} ${card.line}`.includes('PR #41 was closed without merging') };
    }, { inPr: false, said: true }, 'closed without a merge');
  } finally {
    client.close();
    await worker.dispose();
  }
});

test('AC2 the number of the open pull request is GitHub’s, not the one the log names', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  feature(folder, 'F1', { stories: ['S1'], log: [prOpened(9)] });
  branchPrs(folder).set(BRANCH, [pr(41, 'open', head)]);
  const worker = await localWorker({ proj: folder });
  try {
    await settles(async () => {
      const card = await shownCard(worker.port, 'proj', 'F1');
      return [card.column, card.status];
    }, ['inPr', 'PR #41'], 'the number comes from the answer');
  } finally {
    await worker.dispose();
  }
});

const FIVE = ['S1', 'S2', 'S3', 'S4', 'S5'];

test('AC5 five of five on main is Merged; four of five is not', async () => {
  const folder = repo();
  const shas = FIVE.map((sid) => save(folder, BRANCH, sid));
  mergeCommit(folder, shas[3] as string, Date.now() - 2 * MINUTE);
  feature(folder, 'F1', { stories: FIVE });
  const worker = await localWorker({ proj: folder });
  try {
    const four = await shownCard(worker.port, 'proj', 'F1');
    assert.notEqual(four.column, 'merged');
    assert.match(four.line, /\b4 of 5 merged\b/);
    mergeCommit(folder, shas[4] as string);
    await settles(async () => (await shownCard(worker.port, 'proj', 'F1')).column, 'merged', 'the fifth came in');
  } finally {
    await worker.dispose();
  }
});

test('AC6 a second pull request keeps it in In PR, 3 of 5 merged', async () => {
  // F1: three in, a second PR open. F2: all five in, and a PR still open.
  const part = repo('part');
  const partShas = FIVE.map((sid) => save(part, BRANCH, sid));
  mergeCommit(part, partShas[2] as string);
  const all = repo('all');
  const allShas = FIVE.map((sid) => save(all, BRANCH, sid));
  mergeCommit(all, allShas[4] as string);
  const platforms = [[part, partShas, 2], [all, allShas, 4]] as const;
  for (const [folder, shas, merged] of platforms) {
    feature(folder, 'F1', { stories: FIVE });
    const platform = branchPrs(folder);
    platform.set(BRANCH, [pr(41, 'merged', shas[merged] as string), pr(42, 'open', shas[4] as string)]);
    assert.deepEqual(platform.listed(BRANCH).map((p) => p.state), ['merged', 'open'], 'companion: the merged one is listed first');
  }
  const worker = await localWorker({ part, all });
  const shown = async (id: string) => {
    const card = await shownCard(worker.port, id, 'F1');
    return [card.column, card.lane, card.status.startsWith('PR #42'), /\b\d of 5 merged\b/.exec(card.line)?.[0]];
  };
  try {
    await settles(() => shown('part'), ['inPr', 'inPr', true, '3 of 5 merged'], 'three of five');
    await settles(async () => (await shown('all')).slice(0, 3), ['inPr', 'inPr', true], 'an open PR comes first');
  } finally {
    await worker.dispose();
  }
});

interface Gone {
  // The project folder the board reads: the repo itself, or a fresh clone of its origin.
  readonly folder: string;
  readonly head: string;
}

// A bare origin of `source` as GitHub leaves it after the merge: the branch gone, the PR's last commit kept by its own ref.
function bareOrigin(source: string, head: string): string {
  const bare = path.join(tempDir('worker-bare-'), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', '--no-local', source, bare], { stdio: 'pipe' });
  gitAt(bare, ['fetch', '-q', source, head]);
  gitAt(bare, ['update-ref', 'refs/pull/41/head', head]);
  gitAt(bare, ['branch', '-q', '-D', BRANCH]);
  gitAt(bare, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  return bare;
}

function freshClone(bare: string): string {
  const folder = path.join(tempDir('worker-fresh-'), 'proj');
  execFileSync('git', ['clone', '-q', '--no-local', bare, folder], { stdio: 'pipe' });
  return fs.realpathSync.native(folder);
}

const has = (folder: string, sha: string): boolean => {
  try {
    gitAt(folder, ['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
};

// The same clone: merged with a merge commit, then the branch and its folder removed here and on origin.
function mergeCommitThenGone(): Gone {
  const folder = repo('same');
  const bare = path.join(tempDir('worker-bare-'), 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', '--no-local', folder, bare], { stdio: 'pipe' });
  gitAt(folder, ['remote', 'add', 'origin', bare]);
  const head = save(folder, BRANCH, 'S1');
  const work = path.join(path.dirname(folder), 'proj-fF1');
  gitAt(folder, ['worktree', 'add', '-q', work, BRANCH]);
  gitAt(folder, ['push', '-q', 'origin', BRANCH]);
  mergeCommit(folder, head);
  gitAt(folder, ['push', '-q', 'origin', 'main']);
  gitAt(folder, ['worktree', 'remove', work]);
  gitAt(folder, ['push', '-q', 'origin', '--delete', BRANCH]);
  gitAt(folder, ['branch', '-q', '-D', BRANCH]);
  return { folder, head };
}

// A clone that never had the PR's last commit. `message` is the squash commit's.
function squashThenFresh(message: string): Gone {
  const source = repo('source');
  const head = save(source, BRANCH, 'S1');
  squash(source, head, message);
  const bare = bareOrigin(source, head);
  const folder = freshClone(bare);
  assert.equal(has(folder, head), false, 'companion: the clone does not have the commit');
  // And origin does give it by its id.
  const probe = freshClone(bare);
  gitAt(probe, ['fetch', '-q', 'origin', head]);
  assert.equal(has(probe, head), true, 'companion: it can be fetched');
  cleanup(path.dirname(probe), path.dirname(source));
  return { folder, head };
}

const GONE: ReadonlyArray<readonly [string, () => Gone, 'answers' | 'offline']> = [
  ['after a merge commit', mergeCommitThenGone, 'answers'],
  // The branch is gone, so the lines the squash commit carries count: git alone says it.
  ['after a squash that names the story', () => squashThenFresh('Squashed\n\nStory: #S1'), 'offline'],
  ['after a squash, in a clone that never had the PR’s last commit', () => squashThenFresh('Squashed work'), 'answers'],
];

for (const [what, make, platformState] of GONE) {
  test(`AC8 merged stays merged after the branch is deleted: ${what}`, async () => {
    const { folder, head } = make();
    feature(folder, 'F1', { stories: ['S1'], commits: { S1: head } });
    const platform = branchPrs(folder);
    platform.set(BRANCH, [pr(41, 'merged', head)]);
    platform.fail(platformState === 'offline');
    assert.doesNotMatch(gitAt(folder, ['branch', '-a']), /feature\//, 'companion: no such branch here or on origin');
    assert.equal(gitAt(folder, ['ls-remote', '--heads', 'origin', BRANCH]), '');
    const worker = await localWorker({ proj: folder });
    try {
      await settles(async () => (await shownCard(worker.port, 'proj', 'F1')).column, 'merged', what);
      assert.doesNotMatch(gitAt(folder, ['branch', '-a']), /feature\//, 'no branch was made');
    } finally {
      await worker.dispose();
    }
  });
}

// `count` Features of one story each, on main when `merged`, else one save on their branch only.
function many(folder: string, prefix: string, count: number, merged: boolean): readonly string[] {
  return Array.from({ length: count }, (_, i) => {
    const fid = `${prefix}${i}`;
    const head = save(folder, branchOf(fid), `S${fid}`);
    if (merged) mergeCommit(folder, head, Date.now() - 3 * DAY);
    feature(folder, fid, { stories: [`S${fid}`] });
    return fid;
  });
}

// How many git programs were started, from git's own trace; what git itself starts is not counted.
function gitCalls(trace: string): readonly string[] {
  if (!fs.existsSync(trace)) return [];
  return fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    const event = JSON.parse(line) as { event: string; sid: string; argv?: string[] };
    return event.event === 'start' && !event.sid.includes('/') ? [(event.argv ?? []).slice(1).join(' ')] : [];
  });
}

// Waits until no git has been started for a second: what runs behind the board has ended. Timing is the point here.
async function quiet(trace: string): Promise<void> {
  let count = -1;
  while (gitCalls(trace).length !== count) {
    count = gitCalls(trace).length;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

test('AC11 forty finished Features cost one git call and no lookup', async (t) => {
  const first = repo('first');
  const second = makeFolder(path.dirname(first), 'second');
  gitAt(second, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(second, '.gitignore'), 'tasks/\n.claude/\n');
  gitAt(second, ['add', '.gitignore']);
  gitAt(second, ['commit', '-q', '-m', 'base']);
  const finished = many(first, 'done', 40, true);
  const building = [...many(first, 'a', 6, false), ...many(second, 'b', 2, false)].map((fid) => branchOf(fid)).sort();
  const platforms = [branchPrs(first), branchPrs(second)];
  for (const platform of platforms) platform.slow(1);
  const asked = () => platforms.flatMap((p) => p.calls()).sort();
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'first', path: first }, { id: 'second', path: second }]);
  const userHome = tempDir('worker-user-');
  const trace = path.join(tempDir('worker-trace-'), 'git.jsonl');
  const start = () => spawnWorker({ home, env: { HOME: userHome, USERPROFILE: userHome, GIT_TRACE2_EVENT: trace } });
  let worker = await start();
  const doneColumns = async () => {
    const columns = await columnsOf(worker.port);
    return Object.entries(columns).filter(([key, column]) => key.startsWith('first/done') && column === 'completed').length;
  };
  try {
    await settles(async () => {
      await shownBoard(worker.port);
      return asked();
    }, building, 'only the eight that are not merged are asked about, each once');
    assert.equal(await doneColumns(), finished.length, 'companion: the forty are finished');
    await quiet(trace);
    const before = gitCalls(trace).length;
    await shownBoard(worker.port);
    const spent = gitCalls(trace).slice(before);
    t.diagnostic(`git calls for a second board: ${spent.length}; lookups: ${asked().length}`);
    assert.equal(spent.length, 2, `one git call for each project, saw: ${spent.slice(0, 12).join(' | ')}`);
    assert.deepEqual(asked(), building, 'no script is run again');
    const counts = platforms.flatMap((p) => p.counts());
    assert.ok(counts.every((n) => n <= 4), `at most 4 at once, saw ${counts.join(',')}`);

    // A new worker with nothing kept: the first board shows the forty without waiting for any lookup.
    await worker.stop();
    fs.rmSync(path.join(home, 'pull-requests.json'), { force: true });
    for (const platform of platforms) platform.slow(8);
    worker = await start();
    const from = Date.now();
    assert.equal(await doneColumns(), finished.length);
    assert.ok(Date.now() - from < 7000, `the first board took ${Date.now() - from} ms`);
    assert.deepEqual(asked().filter((branch) => branch.includes('/done')), [], 'a finished one is never asked about');
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), userHome, path.dirname(first), path.dirname(trace));
  }
});

test('AC11 with ended runs in runs.json a board still reads each project’s branches once', async () => {
  const first = repo('first');
  const second = repo('second');
  const finished = { first: many(first, 'done', 3, true), second: many(second, 'gone', 2, true) };
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'first', path: first }, { id: 'second', path: second }]);
  const runs = Object.entries(finished).flatMap(([project, fids]) =>
    fids.map((fid, i) => ({ project, fid, run: `00000000-0000-4000-8000-00000000000${i}`, pid: 999999, state: 'ended' })));
  fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs }));
  const userHome = tempDir('worker-user-');
  const trace = path.join(tempDir('worker-trace-'), 'git.jsonl');
  const worker = await spawnWorker({ home, env: { HOME: userHome, USERPROFILE: userHome, GIT_TRACE2_EVENT: trace } });
  try {
    await settles(async () => Object.values(await columnsOf(worker.port)).filter((c) => c === 'completed').length, 5, 'companion: all finished');
    await quiet(trace);
    const before = gitCalls(trace).length;
    await shownBoard(worker.port);
    const spent = gitCalls(trace).slice(before);
    assert.equal(spent.length, 2, `one git call for each project, saw: ${spent.join(' | ')}`);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), userHome, path.dirname(first), path.dirname(second), path.dirname(trace));
  }
});
