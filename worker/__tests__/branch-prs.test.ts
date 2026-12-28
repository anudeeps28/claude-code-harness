// Offline, the app uses what it last knew until it can ask again (story 6jG5GQHcrpg29Qp2: AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, FIXTURE_TIME } from './helpers.js';
import { waitingFor } from '../lib/blockers.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';
import { runProject } from './run-helpers.js';
import { sayYes } from './finished-helpers.js';
import { blockedFeature, built, eventually, lookupStandIn, queueItems, runOf } from './queue-helpers.js';
import { startServer } from '../lib/server.js';
import {
  branchOf, branchPrs, feature, isolateHome, localWorker, mergeCommit, pr, prOpened, repo, save, settles, shownBoard, shownCard, squash,
} from './proof-helpers.js';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, tempHome, useToken } from './helpers.js';
import { writeProjectsFile } from './sse.js';
import { makeStub } from './stub.js';

isolateHome();

const BRANCH = branchOf('F1');
const KEPT = 300;

test('AC3 a failed lookup keeps the last answer, and the next answer is used', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  // No word of a PR: without the answer the card is elsewhere.
  feature(folder, 'F1', { stories: ['S1'] });
  const platform = branchPrs(folder);
  const worker = await localWorker({ proj: folder }, KEPT);
  const where = async () => {
    const card = await shownCard(worker.port, 'proj', 'F1');
    return [card.column, card.status];
  };
  // Asks the board until the stand-in has been called `times` more.
  const askedAgain = async (times: number) => {
    const before = platform.calls().length;
    await eventually(async () => {
      await shownBoard(worker.port);
      return platform.calls().length >= before + times ? true : undefined;
    }, 'the code platform is asked again');
  };
  try {
    assert.deepEqual(await where(), ['upNext', 'Approved · not in Up next'], 'companion: before any PR');
    platform.set(BRANCH, [pr(41, 'open', head)]);
    await settles(where, ['inPr', 'PR #41'], 'the open PR is seen');

    platform.fail(true);
    await askedAgain(2);
    assert.deepEqual(await where(), ['inPr', 'PR #41'], 'a failed lookup keeps the last answer');

    // An answer that is not the agreed one is a failed lookup too.
    platform.fail(false);
    platform.set(BRANCH, [{ ...pr(41, 'open', head), state: 'weird' }]);
    await askedAgain(2);
    assert.deepEqual(await where(), ['inPr', 'PR #41'], 'so does an answer with an unknown state');

    squash(folder, head);
    platform.set(BRANCH, [pr(41, 'merged', head)]);
    await settles(async () => (await where())[0], 'merged', 'the next good answer is used');

    platform.fail(true);
    // A Feature that is merged is asked about again only for a `pr-opened` line newer than the answer.
    const log = path.join(folder, 'tasks', 'features', 'F1', 'progress.log');
    fs.appendFileSync(log, `[harness] ts=${new Date().toISOString()} feature=F1 ${prOpened(41)}\n`);
    await askedAgain(2);
    assert.equal((await where())[0], 'merged', 'and Merged by its word stays');
  } finally {
    await worker.dispose();
  }
});

test('AC3 a waiting Feature does not start on an old answer: it says that GitHub could not be asked', async () => {
  const project = runProject('proj', { F9: {}, S9: {} });
  // On main by a squash only: nothing but the code platform's answer says that B1 is merged.
  const head = save(project, branchOf('B1'), 'SB1');
  squash(project, head);
  feature(project, 'B1', { stories: ['SB1'] });
  blockedFeature(project, 'F9', ['B1']);
  const platform = branchPrs(project);
  platform.set(branchOf('B1'), [pr(7, 'merged', head)]);
  const stub = makeStub({ hold: true });
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const server = await startServer({ home, port: 0, timings: { mergeKeptMs: KEPT } });
  useToken(server.port, home);
  const rig = { stub } as unknown as Parameters<typeof runOf>[0];
  const start = async (fid: string) => {
    const reply = await request(server.port, 'POST', `/api/features/proj/${fid}/start`);
    assert.equal(reply.status, 202, reply.text);
  };
  try {
    // The person says Yes while the answer is new.
    await sayYes(server.port, 'B1');
    await settles(async () => (await shownCard(server.port, 'proj', 'B1')).column, 'merged', 'companion: merged by the answer');
    platform.fail(true);
    // Timing is the criterion: the answer must be older than it may be.
    await new Promise((resolve) => setTimeout(resolve, KEPT * 2));
    await start('F9');
    await start('S9');
    await built(rig, 'S9');
    const reason = await eventually(
      async () => (await queueItems(server.port)).find((i) => i.fid === 'F9')?.reason ?? undefined,
      'F9 says why it waits',
    );
    assert.match(String(reason), /could not be asked/i);
    assert.equal(runOf(rig, 'F9'), undefined, 'it does not start on the old answer');
    assert.equal((await shownCard(server.port, 'proj', 'B1')).column, 'merged', 'the board goes on using it');

    platform.fail(false);
    await eventually(async () => {
      // A change of the list: the scheduler looks again.
      const items = (await queueItems(server.port)).map(({ project: id, fid }) => ({ project: id, fid }));
      const body = JSON.stringify({ items });
      await request(server.port, 'PUT', '/api/queue', { headers: { 'content-type': 'application/json' }, body });
      return runOf(rig, 'F9') === undefined ? undefined : true;
    }, 'F9 starts on the next answer');
  } finally {
    await server.close();
    stub.dispose();
    cleanup(path.dirname(home), path.dirname(project));
  }
});

test('AC3 a harness with no get-branch-prs.sh yet is asked with get-merged-pr.sh', async () => {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  // Dated as the stand-in's `mergedAt`.
  squash(folder, head, 'Work (#7)', Date.parse(FIXTURE_TIME));
  feature(folder, 'F1', { stories: ['S1'] });
  const open = save(folder, branchOf('F2'), 'S2');
  assert.notEqual(open, head);
  feature(folder, 'F2', { stories: ['S2'], log: [prOpened(9)] });
  const platform = lookupStandIn(folder);
  platform.merged(BRANCH, head);
  const worker = await localWorker({ proj: folder });
  try {
    await settles(async () => {
      const cards = [await shownCard(worker.port, 'proj', 'F1'), await shownCard(worker.port, 'proj', 'F2')];
      return cards.map((c) => (['merged', 'completed'].includes(c.column) ? 'merged' : c.column));
    }, ['merged', 'inPr'], 'F1 merged by the older script; F2 has its PR open by its log');
    assert.ok(platform.calls().includes(BRANCH), 'it was asked');
  } finally {
    await worker.dispose();
  }
});

// The platform "none", and no platform at all: git decides, the files say the rest, and no error is shown.
for (const [name, install] of [['no platform scripts', false], ['the scripts of the platform none', true]] as const) {
  test(`AC3 with no code platform git decides and no error is shown: ${name}`, async () => {
    const folder = repo();
    mergeCommit(folder, save(folder, BRANCH, 'S1'));
    feature(folder, 'F1', { stories: ['S1'] });
    save(folder, branchOf('F2'), 'S2');
    feature(folder, 'F2', { stories: ['S2'] });
    if (install) branchPrs(folder).none();
    blockedFeature(folder, 'F9', ['F1']);
    const worker = await localWorker({ proj: folder });
    try {
      // F9 waits for it, so its card asks if it is finished.
      await settles(async () => {
        const card = await shownCard(worker.port, 'proj', 'F1');
        return [card.lane, card.need?.kind];
      }, ['merged', 'finished'], 'git says it is in');
      const other = await shownCard(worker.port, 'proj', 'F2');
      assert.deepEqual([other.column, other.status, other.line], ['upNext', 'Approved · not in Up next', 'Approved · not in Up next']);
      assert.deepEqual((await shownBoard(worker.port)).warnings, []);
      const freed = await waitingFor({ id: 'proj', path: folder }, 'F9', readTrackerItems(folder));
      assert.match(String(freed), /^Starts after Feature F1 is /, 'merged is not enough without the Yes');
    } finally {
      await worker.dispose();
    }
  });
}
