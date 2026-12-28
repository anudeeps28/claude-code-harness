// Merged and In PR come from git and the code platform (story 6jG5GQHcrpg29Qp2: AC1, AC2, AC5, AC6, AC8, AC11), and
// Running and the story bars from the app and git (story 6jG5GQMCRg2xXqGR: AC1, AC2, AC3, AC5, AC6, AC8, AC9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, makeFolder, request, spawnWorker, tempDir, tempHome } from './helpers.js';
import {
  branchOf, branchPrs, columnsOf, DAY, feature, gitAt, isolateHome, localWorker, mergeCommit, MINUTE, pr, prOpened, repo, save,
  saveIn, settles, shownBoard, shownCard, squash, stateFile, stirs, worktree,
} from './proof-helpers.js';
import { built, queue } from './queue-helpers.js';
import { features, runProject, startRig } from './run-helpers.js';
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
  const running = () => platforms.reduce((sum, p) => sum + p.running(), 0);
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
    await settles(running, 0, 'no lookup is on when the first worker is stopped');
    await worker.stop();
    fs.rmSync(path.join(home, 'pull-requests.json'), { force: true });
    for (const platform of platforms) platform.hold(true);
    worker = await start();
    const from = Date.now();
    assert.equal(await doneColumns(), finished.length);
    assert.ok(Date.now() - from < 7000, `the first board took ${Date.now() - from} ms`);
    assert.deepEqual(asked().filter((branch) => branch.includes('/done')), [], 'a finished one is never asked about');
    // Released and waited for, so that nothing holds a script when the folders are deleted.
    for (const platform of platforms) platform.hold(false);
    await settles(() => [asked().length, running()], [building.length * 2, 0], 'every lookup has ended');
  } finally {
    for (const platform of platforms) platform.hold(false);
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


// ── Story 6jG5GQMCRg2xXqGR ──────────────────────────────────────────────────

const barsOf = async (port: number, project: string, fid: string): Promise<readonly string[]> =>
  (await shownCard(port, project, fid)).stories.map((s) => s.bar);

test('AC1 a merged Feature that gets a new commit on its branch has left Merged', async () => {
  const folder = repo();
  mergeCommit(folder, save(folder, BRANCH, 'S1'));
  const work = worktree(folder, BRANCH);
  feature(folder, 'F1', { stories: ['S1'] });
  branchPrs(folder);
  const worker = await localWorker({ proj: folder });
  const column = async () => (await shownCard(worker.port, 'proj', 'F1')).column;
  try {
    await settles(column, 'merged', 'before the commit');
    saveIn(work, null);
    await settles(column, 'running', 'after the commit: it has its branch and folder');
  } finally {
    await worker.dispose();
  }
});

test('AC2 a build the app started is in Running at once', async () => {
  const project = runProject('proj', features('F1'));
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    // The stand-in writes nothing: every story is still pending, and there is no branch for the build yet.
    assert.match(fs.readFileSync(stateFile(project, 'F1'), 'utf8'), /^story S1: status=pending /m);
    assert.doesNotMatch(fs.readFileSync(stateFile(project, 'F1'), 'utf8'), /status=(running|committed|stuck)/);
    assert.equal(gitAt(project, ['branch', '--list', 'feature/*']), '');
    await settles(async () => {
      const { column, lane, status, stories } = await shownCard(rig.worker.port, 'proj', 'F1');
      return [column, lane, status.split(' · ')[0], stories.map((s) => s.bar).includes('done')];
    }, ['running', 'running', 'Starting', false], 'from the start');
  } finally {
    await rig.dispose();
  }
});

test('AC2 a build the app started is "Starting" with its branch and folder, until a story has left pending', async () => {
  const project = runProject('proj', features('F1'));
  // The stand-in makes the build's branch and folder, and writes nothing.
  const script = [{ git: ['worktree', 'add', '-q', '-b', 'feature/$FID-live', '../work-$FID'] }];
  const rig = await startRig({ stub: { script, hold: true }, projects: { proj: project } });
  const work = path.join(path.dirname(project), 'work-F1');
  const look = async () => {
    const { column, status, line } = await shownCard(rig.worker.port, 'proj', 'F1');
    return [column, status.split(' · ')[0], line.split(' · ')[0] === 'Starting'];
  };
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await settles(() => gitAt(project, ['worktree', 'list']).includes('[feature/F1-live]'), true, 'the folder is made');
    assert.match(fs.readFileSync(stateFile(project, 'F1'), 'utf8'), /^story S1: status=pending /m, 'companion: every story is pending');
    await settles(look, ['running', 'Starting', true], 'a folder alone does not end it');
    const state = fs.readFileSync(stateFile(project, 'F1'), 'utf8');
    fs.writeFileSync(stateFile(project, 'F1'), state.replace('story S1: status=pending', 'story S1: status=running'));
    await settles(look, ['running', 'Building', false], 'a story has left pending');
    fs.writeFileSync(stateFile(project, 'F1'), state);
    await settles(look, ['running', 'Starting', true], 'companion: pending again');
    saveIn(work, 'S1');
    await settles(look, ['running', 'Building', false], 'a save');
  } finally {
    await rig.dispose();
  }
});

test('AC2 own branch and folder is Running', async () => {
  // A terminal build: its branch checked out in its own folder, and every story pending in its files.
  const terminal = repo('terminal');
  const work = worktree(terminal, BRANCH);
  feature(terminal, 'F1', { stories: ['S1', 'S2'] });
  // A rebase shows no branch in the folder; `feature-worktree:` names it.
  const rebasing = repo('rebasing');
  save(rebasing, BRANCH, null);
  const folder = worktree(rebasing, BRANCH);
  gitAt(folder, ['checkout', '-q', '--detach']);
  feature(rebasing, 'F1', { stories: ['S1', 'S2'], folder });
  // The branch checked out in the project folder itself, which git lists as a folder too.
  const inPlace = repo('inplace');
  gitAt(inPlace, ['checkout', '-q', '-b', BRANCH]);
  feature(inPlace, 'F1', { stories: ['S1', 'S2'] });
  assert.equal(gitAt(inPlace, ['branch', '--show-current']), BRANCH, 'companion: the project folder has it checked out');
  assert.match(gitAt(terminal, ['worktree', 'list']), new RegExp(`${path.basename(work)} .*\\[${BRANCH}\\]`), 'companion: git lists the folder');
  assert.match(gitAt(rebasing, ['worktree', 'list']), new RegExp(`${path.basename(folder)} .*detached`), 'companion: it shows no branch');
  const worker = await localWorker({ terminal, rebasing, inplace: inPlace });
  try {
    await settles(() => columnsOf(worker.port),
      { 'terminal/F1': 'running', 'rebasing/F1': 'running', 'inplace/F1': 'running' }, 'each has its folder');
    // Its log is days old: a build given up says how quiet it is, and stays.
    assert.match((await shownCard(worker.port, 'terminal', 'F1')).status, /^No new step for \d+ (min|h|d)$/);
  } finally {
    await worker.dispose();
  }
});

test('AC3 no proof of a build is Up next', async () => {
  const says = { S1: 'running step=code' };
  // Each file has a story as running.
  const noBranch = repo('nobranch');
  feature(noBranch, 'F1', { stories: ['S1'], says });
  const noFolder = repo('nofolder');
  save(noFolder, BRANCH, null);
  feature(noFolder, 'F1', { stories: ['S1'], says });
  // Its folder was deleted by hand: git still lists it.
  const deleted = repo('deleted');
  const lost = worktree(deleted, BRANCH);
  fs.rmSync(lost, { recursive: true, force: true });
  feature(deleted, 'F1', { stories: ['S1'], says, folder: lost });
  // The same with a folder that is there: git does answer for these projects.
  const twin = repo('twin');
  worktree(twin, BRANCH);
  feature(twin, 'F1', { stories: ['S1'], says });
  assert.ok(gitAt(deleted, ['worktree', 'list']).includes(path.basename(lost)), 'companion: the deleted folder is still listed');
  assert.equal(fs.existsSync(lost), false);
  const worker = await localWorker({ nobranch: noBranch, nofolder: noFolder, deleted, twin });
  try {
    await settles(() => columnsOf(worker.port), {
      'nobranch/F1': 'upNext', 'nofolder/F1': 'upNext', 'deleted/F1': 'upNext', 'twin/F1': 'running',
    }, 'only the one with a branch and folder is Running');
  } finally {
    await worker.dispose();
  }
});

test('AC5 bars and detail follow the saves', async () => {
  const stories = ['S1', 'S10', 'S.1'];
  // S10 saved on the branch and S.1 on the base; S1, marked running, has no save.
  const saved = repo('saved');
  mergeCommit(saved, save(saved, 'side', 'S.1'));
  const onBase = gitAt(saved, ['rev-parse', 'side']);
  gitAt(saved, ['branch', '-q', '-D', 'side']);
  const onBranch = save(saved, BRANCH, 'S10');
  worktree(saved, BRANCH);
  feature(saved, 'F1', { stories, says: { S1: 'running step=code' } });
  // The marked story is saved already: the first one without a save is the running one.
  const passed = repo('passed');
  save(passed, BRANCH, 'S1');
  worktree(passed, BRANCH);
  feature(passed, 'F1', { stories, says: { S1: 'running step=code' } });
  // Both are only marked committed: the commit S1 names is nowhere, the one S10 names is on the branch, with no line.
  const marked = repo('marked');
  const bare = save(marked, BRANCH, null);
  worktree(marked, BRANCH);
  feature(marked, 'F1', { stories: ['S1', 'S10'], commits: { S1: 'deadbee', S10: bare } });
  assert.match(fs.readFileSync(stateFile(saved, 'F1'), 'utf8'), /story S10: status=pending[^]*story S\.1: status=pending/, 'companion: the files say pending');

  const worker = await localWorker({ saved, passed, marked });
  try {
    await settles(() => barsOf(worker.port, 'saved', 'F1'), ['inProgress', 'done', 'done'], 'saved on the branch or on the base');
    await settles(() => barsOf(worker.port, 'passed', 'F1'), ['done', 'inProgress', 'empty'], 'the marked one has its save');
    const [first, second] = await barsOf(worker.port, 'marked', 'F1');
    assert.deepEqual([first === 'done', second], [false, 'done'], 'a mark alone is no save');

    const reply = await request(worker.port, 'GET', '/api/features/saved/F1');
    assert.equal(reply.status, 200, reply.text);
    const detail = reply.json as { stories: ReadonlyArray<{ sid: string; status: string; commit: string }> };
    const names = (commit: string, sha: string): boolean => commit.length >= 7 && sha.startsWith(commit);
    assert.deepEqual(
      detail.stories.map((s) => [s.sid, s.status, s.sid === 'S1' ? s.commit : names(s.commit, s.sid === 'S10' ? onBranch : onBase)]),
      [['S1', 'running', ''], ['S10', 'committed', true], ['S.1', 'committed', true]],
    );

    // The detail takes a mark alone for no save too: S1 names a commit that is nowhere.
    const onlyMarked = await request(worker.port, 'GET', '/api/features/marked/F1');
    assert.equal(onlyMarked.status, 200, onlyMarked.text);
    const said = onlyMarked.json as {
      stories: ReadonlyArray<{ sid: string; status: string; commit: string }>;
      commits: ReadonlyArray<{ sha: string; story?: string }>;
    };
    assert.deepEqual(said.stories.map((s) => [s.sid, s.status, s.sid === 'S1' ? s.commit : names(s.commit, bare)]),
      [['S1', 'running', ''], ['S10', 'committed', true]]);
    assert.deepEqual(said.commits.map((c) => c.story), ['S10'], 'no commit for S1');
  } finally {
    await worker.dispose();
  }
});

test('AC6 proof wins over each thing the diary can say', async () => {
  const folders: Record<string, string> = {};
  const expected: Record<string, string> = {};
  const add = (id: string, column: string, folder: string): string => {
    folders[id] = folder;
    expected[`${id}/F1`] = column;
    return folder;
  };
  const running = { S1: 'running step=code' };

  // pr-opened, and GitHub lists no open PR.
  const opened = add('opened', 'running', repo('opened'));
  save(opened, BRANCH, 'S1');
  worktree(opened, BRANCH);
  branchPrs(opened);
  feature(opened, 'F1', { stories: ['S1'], log: [prOpened(41)] });
  // run-finished, and all of its work is on main.
  const finished = add('finished', 'merged', repo('finished'));
  mergeCommit(finished, save(finished, BRANCH, 'S1'));
  feature(finished, 'F1', { stories: ['S1'], log: ['event=run-finished phase=shipping'] });
  // A story running, and no branch.
  const gone = add('nobranch', 'upNext', repo('nobranch'));
  feature(gone, 'F1', { stories: ['S1'], says: running });
  // A story committed, and no such commit.
  const phantom = add('nocommit', 'upNext', repo('nocommit'));
  feature(phantom, 'F1', { stories: ['S1'], commits: { S1: 'deadbee' } });
  // Nothing written, and everything merged.
  const silent = add('silent', 'merged', repo('silent'));
  mergeCommit(silent, save(silent, BRANCH, 'S1'));
  feature(silent, 'F1', { stories: ['S1'] });
  // No proof: no repository, so the files decide.
  const plain = (name: string): string => makeFolder(tempDir('worker-plain-'), name);
  feature(add('norepo-running', 'running', plain('running')), 'F1', { stories: ['S1'], says: running });
  feature(add('norepo-opened', 'inPr', plain('opened')), 'F1', { stories: ['S1'], log: [prOpened(41)] });
  feature(add('norepo-pending', 'upNext', plain('pending')), 'F1', { stories: ['S1'] });
  // No proof: GitHub never answers, so the log's word of a PR counts.
  const offline = add('offline', 'inPr', repo('offline'));
  save(offline, BRANCH, 'S1');
  branchPrs(offline).fail(true);
  feature(offline, 'F1', { stories: ['S1'], log: [prOpened(41)] });

  const worker = await localWorker(folders);
  try {
    await settles(() => columnsOf(worker.port), expected, 'the proof’s side each time, and the files where there is none');
    const reply = await request(worker.port, 'GET', '/api/features/nocommit/F1');
    assert.equal(reply.status, 200, reply.text);
    const detail = reply.json as { stories: ReadonlyArray<{ sid: string; status: string; commit: string }>; commits: readonly unknown[] };
    assert.deepEqual([detail.stories.map((s) => [s.sid, s.status, s.commit]), detail.commits], [[['S1', 'pending', '']], []],
      'committed and no such commit: the detail says so too');
  } finally {
    await worker.dispose();
  }
});

test('AC6 a pr-opened line written after GitHub answered is asked about again', async () => {
  const folder = repo();
  save(folder, BRANCH, 'S1');
  worktree(folder, BRANCH);
  feature(folder, 'F1', { stories: ['S1'] });
  const platform = branchPrs(folder);
  // Answers are kept for the usual 5 minutes: only the line can have it asked again here. The time is set for the whole
  // process, and the tests before this one shorten it.
  const worker = await localWorker({ proj: folder }, 5 * MINUTE);
  const column = async () => (await shownCard(worker.port, 'proj', 'F1')).column;
  const answers = path.join(worker.home, 'pull-requests.json');
  try {
    await settles(async () => {
      await column();
      return fs.existsSync(answers) && fs.readFileSync(answers, 'utf8').includes(BRANCH);
    }, true, 'the first answer is in');
    assert.equal(platform.calls().length, 1);
    const log = path.join(path.dirname(stateFile(folder, 'F1')), 'progress.log');
    fs.appendFileSync(log, `[harness] ts=${new Date().toISOString()} feature=F1 ${prOpened(41)}\n`);
    // GitHub still lists nothing: the second answer beats the line.
    await settles(async () => [await column(), platform.calls().length], ['running', 2], 'asked a second time, and no open PR');
  } finally {
    await worker.dispose();
  }
});

test('AC8 the step and a terminal build’s question still come from its files', async () => {
  const folder = repo();
  const first = save(folder, BRANCH, 'S1');
  worktree(folder, BRANCH);
  feature(folder, 'F1', { stories: ['S1', 'S2'], commits: { S1: first }, says: { S2: 'running step=tests' } });
  stirs(folder, 'F1');
  const worker = await localWorker({ proj: folder });
  const look = () => shownCard(worker.port, 'proj', 'F1');
  try {
    await settles(async () => (await look()).line, 'Story 2 · writing tests', 'the step');
    assert.deepEqual(await barsOf(worker.port, 'proj', 'F1'), ['done', 'inProgress'], 'companion: the story at that step has no save');
    assert.equal((await look()).column, 'running');
    fs.writeFileSync(path.join(path.dirname(stateFile(folder, 'F1')), 'questions.json'), '[{"id":"q1","text":"Which way?","answer":null}]');
    await settles(async () => {
      const { column, lane, need } = await look();
      return [column, lane, need?.kind, need?.text];
    }, ['needsYou', 'running', 'question', 'Which way?'], 'the question of the terminal build');
  } finally {
    await worker.dispose();
  }
});

test('AC9 three merged, two being built, is Running, 3 of 5 merged', async () => {
  const folder = repo();
  const shas = ['S1', 'S2', 'S3'].map((sid) => save(folder, BRANCH, sid));
  mergeCommit(folder, shas[2] as string);
  worktree(folder, BRANCH);
  feature(folder, 'F1', { stories: FIVE, says: { S4: 'running step=tests' } });
  stirs(folder, 'F1');
  branchPrs(folder);
  const worker = await localWorker({ proj: folder });
  try {
    await settles(async () => {
      const { column, lane, line, stories } = await shownCard(worker.port, 'proj', 'F1');
      return [column, lane, line, stories.map((s) => s.bar)];
    }, ['running', 'running', '3 of 5 merged · Story 4 · writing tests', ['done', 'done', 'done', 'inProgress', 'empty']], 'the card');
  } finally {
    await worker.dispose();
  }
});
