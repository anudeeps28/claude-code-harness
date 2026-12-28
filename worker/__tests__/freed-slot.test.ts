// A slot that an open PR has freed stays free (story 6jG5GQMCRg2xXqGR, review: AC7).
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lastProof } from '../lib/proof.js';
import { readRuns } from '../lib/runs-file.js';
import { proveEnded, saveFreed } from '../lib/slots.js';
import { accepted } from './control-helpers.js';
import { answered, nextRuns, question } from './gate-helpers.js';
import { cleanup, request, spawnWorker, tempHome } from './helpers.js';
import { writeProjectsFile } from './sse.js';
import {
  branchOf, branchPrs, feature, isolateHome, localWorker, mergeCommit, pr, prOpened, repo, save, saveIn, settles, shownBoard, shownCard, stirs, worktree,
} from './proof-helpers.js';
import { claimFeature, features, runProject, taskFile, writeTask } from './run-helpers.js';
import { makeStub } from './stub.js';
import type { StubConfig } from './stub.js';
import { STAY, turnEndingWith } from './turn-helpers.js';

const userHome = isolateHome();

const FIDS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
const KEPT = 300;

test('AC7 a slot freed by an open PR stays free when the PR is closed, also after a restart; a new run holds one', async () => {
  const project = runProject('proj', features(...FIDS));
  const platform = branchPrs(project);
  // Each program waits for the test's word, then ends before its PR or finish.
  const stub = makeStub({ script: [{ gate: 'end-$FID' }, { fail: 'the program ended' }] });
  const local = await localWorker({ proj: project }, KEPT);
  fs.writeFileSync(path.join(local.home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  let port = local.port;
  let again: Awaited<ReturnType<typeof spawnWorker>> | undefined;
  const post = async (fid: string, what: string) => {
    const reply = await request(port, 'POST', `/api/features/proj/${fid}/${what}`);
    assert.equal(reply.status, 202, `${what} ${fid}: ${reply.text}`);
  };
  const started = (fid: string): number => stub.runs().filter((r) => stub.stdin(r).includes(`/implement --resume ${fid}"`)).length;
  const inUse = async () => (await shownBoard(port)).slots.inUse;
  const holds = async (fid: string) => (await shownCard(port, 'proj', fid)).status.includes('holds a slot');
  try {
    for (const fid of FIDS.slice(0, 5)) {
      await post(fid, 'start');
      await settles(() => started(fid), 1, `${fid} is built`);
      stub.signal(`end-${fid}`);
      await settles(() => holds(fid), true, `${fid} has ended and holds its slot`);
    }
    await post('F6', 'start');
    assert.deepEqual([await inUse(), started('F6')], [5, 0], 'companion: no slot for a sixth');

    const head = save(project, 'feature/F1-live', 'S1');
    platform.set('feature/F1-live', [pr(41, 'open', head)]);
    await settles(async () => [await inUse(), started('F6')], [5, 1], 'the open PR frees F1’s slot and the sixth starts');

    platform.set('feature/F1-live', [pr(41, 'closed', head)]);
    const closed = async () => (await shownCard(port, 'proj', 'F1')).line.includes('PR #41 was closed without merging');
    await settles(closed, true, 'the closed PR is seen');
    assert.deepEqual([await inUse(), await holds('F1')], [5, false], 'F1 takes no slot back');

    await local.close();
    again = await spawnWorker({ home: local.home, env: { HOME: userHome, USERPROFILE: userHome } });
    port = again.port;
    await settles(closed, true, 'the new worker has the answer');
    assert.deepEqual([await inUse(), await holds('F1')], [5, false], 'after a restart');

    // A place for it, and F1 is built again: that run holds a slot when it ends, as any does.
    await post('F2', 'park');
    await settles(inUse, 4, 'companion: parked, F2 gives its slot back');
    await post('F1', 'start');
    await settles(() => started('F1'), 2, 'F1 is built again');
    await settles(async () => [await inUse(), await holds('F1')], [5, true], 'the new run holds a slot');
  } finally {
    await again?.stop();
    stub.dispose();
    await local.dispose();
  }
});

const RUN = { run: '00000000-0000-4000-8000-000000000001', pid: 999999, state: 'ended' } as const;
const LIVE = 'feature/F1-live';

const saveRuns = (home: string, runs: readonly unknown[]): void => fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs }));

// A worker that builds F1 with the program `config` describes, and the PRs of F1's branch.
async function buildingF1(config: StubConfig) {
  const project = runProject('proj');
  const platform = branchPrs(project);
  const stub = makeStub(config);
  const local = await localWorker({ proj: project }, KEPT);
  const settings = (more: Readonly<Record<string, unknown>> = {}): void =>
    fs.writeFileSync(path.join(local.home, 'settings.json'), JSON.stringify({ claudePath: stub.path, ...more }));
  settings();
  const { port } = local;
  // Its programs that have claimed F1.
  const builds = (): number => stub.runs().filter((r) => stub.stdin(r).includes('/implement --resume F1"') && stub.claimOutput(r) !== '').length;
  const shown = async () => {
    const [card, { slots }] = [await shownCard(port, 'proj', 'F1'), await shownBoard(port)];
    return { lane: card.lane, status: card.status, inUse: slots.inUse };
  };
  const dispose = async (): Promise<void> => {
    stub.dispose();
    await local.dispose();
  };
  try {
    assert.equal((await request(port, 'POST', '/api/features/proj/F1/start')).status, 202);
    await settles(builds, 1, 'F1 is built');
  } catch (error) {
    await dispose();
    throw error;
  }
  let saved: string | undefined;
  const head = (): string => (saved ??= save(project, LIVE, 'S1'));
  return {
    port, project, stub, settings, builds, shown,
    prIs: (state: 'open' | 'closed', at = head()): void => platform.set(LIVE, [pr(41, state, at)]),
    // The first one was closed.
    secondPrOpens: (): void => platform.set(LIVE, [pr(41, 'closed', head()), pr(42, 'open', head())]),
    dispose,
  };
}

test('AC7 a build stopped by the person keeps its slot, "Paused" and Resume while its PR is open and once it is closed', async () => {
  const f1 = await buildingF1({ script: [{ claim: true }, STAY] });
  try {
    await accepted(f1.port, 'F1', 'stop');
    await settles(async () => (await f1.shown()).status, 'Paused', 'F1 is paused');
    f1.prIs('open');
    await settles(f1.shown, { lane: 'inPr', status: 'PR #41 · Paused', inUse: 1 }, 'its PR is open');
    f1.prIs('closed');
    const closed = async () => {
      const card = await shownCard(f1.port, 'proj', 'F1');
      return [card.line.includes('PR #41 was closed without merging'), card.status, (await f1.shown()).inUse];
    };
    await settles(closed, [true, 'Paused', 1], 'its PR is closed');
    await accepted(f1.port, 'F1', 'resume');
    await settles(f1.builds, 2, 'Resume carries it on');
  } finally {
    await f1.dispose();
  }
});

test('AC7 a build that stopped at its question keeps its slot while its PR is open, and an answer restarts it, also a later one', async () => {
  const asks = 'Which name?';
  const f1 = await buildingF1({ script: [{ claim: true }, { questions: [question('q1', asks)] }, ...turnEndingWith(asks)] });
  try {
    await settles(f1.shown, { lane: 'running', status: 'Question · holds a slot', inUse: 1 }, 'F1 has stopped at its question');
    f1.prIs('open');
    await settles(f1.shown, { lane: 'inPr', status: 'Question · holds a slot', inUse: 1 }, 'its PR is open');

    nextRuns(f1.stub, { script: [{ claim: true }, STAY] });
    f1.settings({ allowCommitPush: false });
    await answered(f1.port, 'F1', { question: 'q1', option: 'a' });
    const refused = async () => {
      const { status, inUse } = await f1.shown();
      return [status.startsWith('PR #41 · holds a slot · not restarted: '), inUse];
    };
    await settles(refused, [true, 1], 'the answer could not restart it, and no question is open');

    f1.settings();
    await answered(f1.port, 'F1', { question: 'q1', option: 'b' });
    await settles(f1.builds, 2, 'the later answer restarts it');
  } finally {
    await f1.dispose();
  }
});

test('AC4 a build that stopped at a stuck story keeps its slot and Resume while its PR is open', async () => {
  const stuck = { state: ['set', '--feature', 'F1', '--story', 'S1', 'status=stuck'] };
  const f1 = await buildingF1({ script: [{ claim: true }, stuck, ...turnEndingWith('Stuck.')] });
  try {
    await settles(f1.shown, { lane: 'running', status: 'Stuck · holds a slot', inUse: 1 }, 'F1 has stopped at a stuck story');
    // Not saved on the branch, so that the story stays stuck.
    f1.prIs('open', save(f1.project, LIVE, null));
    await settles(f1.shown, { lane: 'inPr', status: 'Stuck · holds a slot', inUse: 1 }, 'its PR is open, and it is stuck');
    nextRuns(f1.stub, { script: [{ claim: true }, STAY] });
    await accepted(f1.port, 'F1', 'resume');
    await settles(f1.builds, 2, 'Resume carries it on');
  } finally {
    await f1.dispose();
  }
});

const AGAIN = 'Stopped before it finished · start it again';
const CLOSED = 'PR #41 was closed without merging';

const FINISHED = 'event=run-finished phase=shipping detail=""';
// Script steps that log these events, as of long ago or of the moment the test names.
const logs = (events: readonly string[], ts = '2026-12-10T10:00:00Z') =>
  events.map((event) => ({ append: 'tasks/features/F1/progress.log', text: `[harness] ts=${ts} feature=F1 ${event}\n` }));

for (const [what, events] of [['only GitHub showed', []], ['was logged', [prOpened(41)]], ['was logged by a finished run', [prOpened(41), FINISHED]]] as const) {
  test(`AC4 a build whose PR ${what} and is closed unmerged is stopped, not Building, and Start works`, async () => {
    const opens = logs(events);
    const f1 = await buildingF1({ script: [{ claim: true }, ...opens, { gate: 'end' }, { fail: 'the program ended' }] });
    try {
      f1.prIs('open');
      await settles(async () => (await f1.shown()).status, 'PR #41', 'its PR is open');
      f1.stub.signal('end');
      await settles(f1.shown, { lane: 'inPr', status: 'PR #41', inUse: 0 }, 'it has ended and its slot is free');
      f1.prIs('closed');
      const card = async () => {
        const { column, lane, status, line: under } = await shownCard(f1.port, 'proj', 'F1');
        return { column, lane, status, closed: under.endsWith(`${AGAIN} · ${CLOSED}`), inUse: (await f1.shown()).inUse };
      };
      await settles(card, { column: 'needsYou', lane: 'running', status: AGAIN, closed: true, inUse: 0 }, 'its PR is closed');
      nextRuns(f1.stub, { script: [{ claim: true }, STAY] });
      assert.equal((await request(f1.port, 'POST', '/api/features/proj/F1/start')).status, 202);
      await settles(f1.builds, 2, 'Start builds it again');
    } finally {
      await f1.dispose();
    }
  });
}

test('AC4 a freed build is never Building with no run behind it; one a terminal took up is, and with no new answer nothing flips', async () => {
  const finished = [prOpened(41), FINISHED];
  // [the project, its entry in runs.json, its PR, column, lane, status, its log]
  const cases = [
    ['finished', { freed: true }, 'closed', 'needsYou', 'running', AGAIN, finished],
    // Finished by a terminal: no run is on either.
    ['terminalFinished', { freed: true }, 'closed', 'needsYou', 'running', AGAIN, finished],
    ['taskClosed', { freed: true }, 'closed', 'completed', 'completed', 'Finished, no PR', finished],
    ['freed', { freed: true }, 'closed', 'needsYou', 'running', AGAIN],
    // Parked, then out of the list as its PR was logged.
    ['parked', { control: 'parked' }, 'closed', 'needsYou', 'running', AGAIN],
    ['terminal', { freed: true }, 'closed', 'running', 'running', 'Building · Story S2'],
    ['offline', { freed: true }, 'open', 'inPr', 'inPr', 'PR #41'],
  ] as const satisfies ReadonlyArray<readonly unknown[]>;
  const folders: Record<string, string> = {};
  const heads: Record<string, string> = {};
  const platforms: Record<string, ReturnType<typeof branchPrs>> = {};
  for (const [id, , , , , , log] of cases) {
    const folder = repo(id);
    const work = worktree(folder, branchOf('F1'));
    folders[id] = folder;
    heads[id] = saveIn(work, 'S1');
    feature(folder, 'F1', { stories: ['S1', 'S2'], ...(log === undefined ? {} : { log }) });
    stirs(folder, 'F1');
    platforms[id] = branchPrs(folder);
    platforms[id].set(branchOf('F1'), [pr(41, 'open', heads[id])]);
  }
  for (const id of ['terminal', 'terminalFinished']) claimFeature(folders[id] as string, 'terminal-session');
  writeTask(folders['taskClosed'] as string, 'F1');
  const task = taskFile(folders['taskClosed'] as string, 'F1');
  fs.writeFileSync(task, fs.readFileSync(task, 'utf8').replace('state: open', 'state: closed'));
  const worker = await localWorker(folders, KEPT);
  const shown = async () => Object.fromEntries((await shownBoard(worker.port)).cards.map((c) => [c.project, [c.column, c.lane, c.status]]));
  try {
    saveRuns(worker.home, cases.map(([id, more]) => ({ ...RUN, project: id, fid: 'F1', ...more })));
    await settles(shown, Object.fromEntries(cases.map(([id]) => [id, ['inPr', 'inPr', 'PR #41']])), 'companion: all are in a PR');
    platforms['offline']?.fail(true);
    for (const [id, , state] of cases) platforms[id]?.set(branchOf('F1'), [pr(41, state, heads[id] as string)]);
    await settles(shown, Object.fromEntries(cases.map(([id, , , column, lane, status]) => [id, [column, lane, status]])), 'the PRs are closed, or cannot be asked');
  } finally {
    await worker.dispose();
  }
});

test('AC4 only a PR known to be closed makes a freed build stopped: one merged but not proven yet is in PR, with no answer it says how quiet it is', async () => {
  // [the project, what runs.json says beside "ended", its PR or no answer at all, column, lane, status]
  const cases = [
    ['merged', { freed: true }, 'merged', 'inPr', 'inPr', 'PR #41'],
    ['pausedMerged', { control: 'paused' }, 'merged', 'inPr', 'inPr', 'PR #41 · Paused'],
    ['unasked', { freed: true }, null, 'running', 'running', 'No new step for N min'],
    ['noFolder', { freed: true }, null, 'upNext', 'upNext', 'Approved · not in Up next'],
  ] as const;
  const folders: Record<string, string> = {};
  for (const [id, , state] of cases) {
    const folder = repo(id);
    folders[id] = folder;
    if (id === 'noFolder') save(folder, branchOf('F1'), 'S1');
    else saveIn(worktree(folder, branchOf('F1')), 'S1');
    feature(folder, 'F1', { stories: ['S1', 'S2'] });
    stirs(folder, 'F1');
    // Its last commit is not in this clone.
    if (state !== null) branchPrs(folder).set(branchOf('F1'), [pr(41, state, 'f'.repeat(40))]);
  }
  const worker = await localWorker(folders);
  const shown = async () =>
    Object.fromEntries((await shownBoard(worker.port)).cards.map((c) => [c.project, [c.column, c.lane, c.status.replace(/\d+ min/, 'N min')]]));
  try {
    saveRuns(worker.home, cases.map(([id, more]) => ({ ...RUN, project: id, fid: 'F1', ...more })));
    await settles(shown, Object.fromEntries(cases.map(([id, , , ...card]) => [id, card])), 'the cards');
  } finally {
    await worker.dispose();
  }
});

// F1 built once, with its PR and its end in the log; the PR has been closed, or is still open.
async function builtBefore(now: 'open' | 'closed') {
  const f1 = await buildingF1({ script: [{ claim: true }, ...logs([prOpened(41), FINISHED]), { gate: 'end' }, { fail: 'the program ended' }] });
  try {
    f1.prIs('open');
    await settles(async () => (await f1.shown()).status, 'PR #41', 'its PR is open');
    f1.stub.signal('end');
    await settles(f1.shown, { lane: 'inPr', status: 'PR #41', inUse: 0 }, 'the first build has ended');
    if (now === 'closed') {
      f1.prIs('closed');
      await settles(async () => (await shownCard(f1.port, 'proj', 'F1')).line.includes(CLOSED), true, 'its PR is closed');
    }
  } catch (error) {
    await f1.dispose();
    throw error;
  }
  return {
    ...f1,
    again: async (script: readonly unknown[]): Promise<void> => {
      nextRuns(f1.stub, { script: [{ claim: true }, ...script] });
      assert.equal((await request(f1.port, 'POST', '/api/features/proj/F1/start')).status, 202);
      await settles(f1.builds, 2, 'it is built again');
    },
  };
}

test('AC7 a second build after a closed PR that stops at a question holds its slot, and the answer restarts it', async () => {
  const f1 = await builtBefore('closed');
  try {
    await f1.again([{ questions: [question('q1', 'Which name?')] }, ...turnEndingWith('Which name?')]);
    await settles(f1.shown, { lane: 'running', status: 'Question · holds a slot', inUse: 1 }, 'the second build asks');
    nextRuns(f1.stub, { script: [{ claim: true }, STAY] });
    await answered(f1.port, 'F1', { question: 'q1', option: 'a' });
    await settles(f1.builds, 3, 'the answer restarts it');
  } finally {
    await f1.dispose();
  }
});

test('AC7 a second build after a closed PR that waits is not ended, and once stopped is "Paused" with Resume', async () => {
  const f1 = await builtBefore('closed');
  try {
    await f1.again([...turnEndingWith('What now?'), STAY]);
    await settles(f1.shown, { lane: 'running', status: 'Waiting on you', inUse: 1 }, 'the second build waits');
    await accepted(f1.port, 'F1', 'stop');
    await settles(f1.shown, { lane: 'running', status: 'Paused', inUse: 1 }, 'the second build is paused');
    nextRuns(f1.stub, { script: [{ claim: true }, STAY] });
    await accepted(f1.port, 'F1', 'resume');
    await settles(f1.builds, 3, 'Resume carries it on');
  } finally {
    await f1.dispose();
  }
});

test('AC7 a second build after a closed PR that opens a new one and ends gives its slot back', async () => {
  const f1 = await builtBefore('closed');
  try {
    // Later than the start of the second build, whenever that is.
    await f1.again([...logs([prOpened(42), FINISHED], new Date(Date.now() + 60_000).toISOString()), ...turnEndingWith('Done.')]);
    f1.secondPrOpens();
    await settles(f1.shown, { lane: 'inPr', status: 'PR #42', inUse: 0 }, 'the second PR is open');
  } finally {
    await f1.dispose();
  }
});

test('AC7 a build carried on while its PR is open gives its slot back by the old line, also once the PR is closed', async () => {
  const f1 = await builtBefore('open');
  try {
    await f1.again([STAY]);
    assert.equal((await f1.shown()).inUse, 1, 'companion: it is on');
    await accepted(f1.port, 'F1', 'stop');
    await settles(f1.shown, { lane: 'inPr', status: 'PR #41', inUse: 0 }, 'its slot is free');
    f1.prIs('closed');
    await settles(f1.shown, { lane: 'running', status: AGAIN, inUse: 0 }, 'and stays free');
  } finally {
    await f1.dispose();
  }
});

// Ended builds F1 to F<count>, each with one story saved on its branch.
function endedBuilds(count: number) {
  const folder = repo();
  const fids = Array.from({ length: count }, (_, i) => `F${i + 1}`);
  const heads = fids.map((fid) => {
    feature(folder, fid, { stories: [`${fid}-S1`] });
    return save(folder, branchOf(fid), `${fid}-S1`);
  });
  const project = { id: 'proj', path: folder };
  const looked = (): readonly string[] => fids.filter((fid) => lastProof(project, fid) !== undefined);
  return { folder, project, heads, looked, runs: fids.map((fid) => ({ ...RUN, project: 'proj', fid })) };
}

test('AC7 the detail looks at its own Feature only, and a build whose slot is free is not looked at again', async () => {
  const { folder, project, looked, runs } = endedBuilds(4);
  const worker = await localWorker({ proj: folder });
  try {
    saveRuns(worker.home, runs);
    assert.equal((await request(worker.port, 'GET', '/api/features/proj/F2')).status, 200);
    assert.deepEqual(looked(), ['F2'], 'one detail, one Feature read');
    await proveEnded(worker.home, [project], runs.map((r) => (r.fid === 'F3' ? { ...r, freed: true } : r)));
    assert.deepEqual(looked(), ['F1', 'F2', 'F4'], 'all but the freed one');
  } finally {
    await worker.dispose();
  }
});

// A new order for Up next, which asks for a pass.
const reorder = (port: number) => {
  const body = JSON.stringify({ items: [] });
  return request(port, 'PUT', '/api/queue', { headers: { 'content-type': 'application/json', 'content-length': String(body.length) }, body });
};

// Nothing can be saved in runs.json until `allow`. `tries` counts the writes that were refused.
function refuseWrites() {
  const rename = fs.renameSync;
  let refusing = true;
  let tries = 0;
  const patched = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (!refusing || path.basename(String(to)) !== 'runs.json') return rename(from, to);
    tries += 1;
    throw Object.assign(new Error('the write was refused'), { code: 'EIO' });
  });
  const errors = mock.method(console, 'error', () => undefined);
  return {
    allow: (): void => void (refusing = false),
    tries: () => tries,
    logged: () => errors.mock.calls.filter((c) => String(c.arguments[0]).includes('could not be saved')).length,
    restore: (): void => {
      patched.mock.restore();
      errors.mock.restore();
    },
  };
}

test('AC7 a freed slot that cannot be saved stays free, is logged once, and is saved by a later pass of Up next', async () => {
  const { folder, heads, runs } = endedBuilds(1);
  const platform = branchPrs(folder);
  const worker = await localWorker({ proj: folder }, KEPT);
  const shown = async () => {
    const card = await shownCard(worker.port, 'proj', 'F1');
    return [card.line.includes('PR #41 was closed without merging'), (await shownBoard(worker.port)).slots.inUse];
  };
  saveRuns(worker.home, runs);
  const writes = refuseWrites();
  try {
    await settles(shown, [false, 1], 'companion: it holds a slot');
    platform.set(branchOf('F1'), [pr(41, 'open', heads[0] as string)]);
    await settles(shown, [false, 0], 'the open PR frees it');
    platform.set(branchOf('F1'), [pr(41, 'closed', heads[0] as string)]);
    await settles(async () => (await shown())[0], true, 'the closed PR is seen');
    assert.deepEqual([await shown(), writes.logged()], [[true, 0], 1], 'its slot stays free, and the failure is said once');
    assert.equal(readRuns(worker.home)[0]?.freed, undefined, 'companion: nothing was saved');

    writes.allow();
    assert.equal((await reorder(worker.port)).status, 200);
    await settles(() => readRuns(worker.home)[0]?.freed, true, 'the next pass saves it');
  } finally {
    writes.restore();
    await worker.dispose();
  }
});

test('AC7 only a pass of Up next tries again to save a freed slot, not each reading', async () => {
  const { folder, project, runs } = endedBuilds(1);
  const worker = await localWorker({ proj: folder });
  await worker.close();
  saveRuns(worker.home, runs);
  // Merged: proven by git alone.
  mergeCommit(folder, branchOf('F1'));
  const writes = refuseWrites();
  try {
    for (const _ of [1, 2, 3]) await proveEnded(worker.home, [project], readRuns(worker.home));
    assert.deepEqual([writes.tries(), writes.logged()], [1, 1], 'three readings');
    saveFreed(worker.home);
    assert.deepEqual([writes.tries(), writes.logged()], [2, 1], 'one pass');
    writes.allow();
    saveFreed(worker.home);
    assert.equal(readRuns(worker.home)[0]?.freed, true, 'saved once it can be');
  } finally {
    writes.restore();
    await worker.dispose();
  }
});

test('AC5 a second build after a closed PR that a crash of the worker ended reads "Paused" at the next start', async () => {
  const project = runProject('proj');
  const platform = branchPrs(project);
  platform.set(LIVE, [pr(41, 'closed', save(project, LIVE, 'S1'))]);
  // The first build's PR and end, long before the second one starts.
  for (const event of [prOpened(41), FINISHED]) {
    fs.appendFileSync(path.join(project, 'tasks', 'features', 'F1', 'progress.log'), `[harness] ts=2026-12-10T10:00:00Z feature=F1 ${event}\n`);
  }
  const stub = makeStub({ script: [{ claim: true }, STAY] });
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const env = { HOME: userHome, USERPROFILE: userHome };
  let worker = await spawnWorker({ home, env });
  try {
    const started = await request(worker.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(started.status, 202, started.text);
    await settles(() => stub.runs().filter((r) => stub.claimOutput(r) !== '').length, 1, 'the second build is on');
    await worker.crash();
    worker = await spawnWorker({ home, env });
    const shown = async () => {
      const card = await shownCard(worker.port, 'proj', 'F1');
      return { status: card.status, closed: card.line.includes('PR #41 was closed without merging'), inUse: (await shownBoard(worker.port)).slots.inUse };
    };
    await settles(shown, { status: 'Paused', closed: true, inUse: 1 }, 'the next worker says it is paused');
  } finally {
    await worker.stop();
    stub.dispose();
    cleanup(path.dirname(home), path.dirname(project));
  }
});
