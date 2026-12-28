// What the code platform said is kept in <home>/pull-requests.json and used after a restart (story 6jG5GQHcrpg29Qp2: AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, spawnWorker, tempDir, tempHome } from './helpers.js';
import { branchOf, branchPrs, columnsOf, feature, pr, repo, save, settles, shownBoard, shownCard, squash } from './proof-helpers.js';
import { writeProjectsFile } from './sse.js';

const BRANCH = branchOf('F1');

// An open PR in one project, a squash-merged one in another. Both logs say nothing of a PR.
function twoProjects() {
  const open = repo('open');
  const openHead = save(open, BRANCH, 'S1');
  feature(open, 'F1', { stories: ['S1'] });
  const openPlatform = branchPrs(open);
  openPlatform.set(BRANCH, [pr(41, 'open', openHead)]);
  const done = repo('done');
  const doneHead = save(done, BRANCH, 'S1');
  squash(done, doneHead);
  feature(done, 'F1', { stories: ['S1'] });
  const donePlatform = branchPrs(done);
  donePlatform.set(BRANCH, [pr(42, 'merged', doneHead)]);
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'open', path: open }, { id: 'done', path: done }]);
  const userHome = tempDir('worker-user-');
  return {
    home,
    heads: [openHead, doneHead],
    platforms: [openPlatform, donePlatform],
    start: () => spawnWorker({ home, env: { HOME: userHome, USERPROFILE: userHome } }),
    remove: () => cleanup(path.dirname(home), userHome, path.dirname(open), path.dirname(done)),
  };
}

const BY_WORD = { 'open/F1': 'inPr', 'done/F1': 'merged' };

test('AC3 a restart with no network shows what was known', async () => {
  const made = twoProjects();
  const file = path.join(made.home, 'pull-requests.json');
  let worker = await made.start();
  try {
    await settles(() => columnsOf(worker.port), BY_WORD, 'by the answers');
    await settles(() => made.heads.map((sha) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(sha)), [true, true], 'the answers are kept in the file');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    await worker.stop();
    for (const platform of made.platforms) platform.fail(true);
    worker = await made.start();
    // The first board, with no lookup waited for.
    assert.deepEqual(await columnsOf(worker.port), BY_WORD, 'shown from the file');
    assert.equal((await shownCard(worker.port, 'open', 'F1')).status, 'PR #41');

    await worker.stop();
    fs.rmSync(file);
    worker = await made.start();
    const without = await columnsOf(worker.port);
    assert.deepEqual([without['open/F1'], without['done/F1']], ['upNext', 'upNext'], 'the files alone do not put the cards there');
  } finally {
    await worker.stop();
    made.remove();
  }
});

test('AC3 a pull-requests.json that cannot be read is a warning on the board and is made again', async () => {
  const made = twoProjects();
  const file = path.join(made.home, 'pull-requests.json');
  fs.writeFileSync(file, 'not json {');
  const worker = await made.start();
  try {
    await settles(async () => (await shownBoard(worker.port)).warnings.some((w) => w.includes('pull-requests.json')), true, 'the board says so');
    await settles(() => columnsOf(worker.port), BY_WORD, 'by the answers');
    await settles(() => {
      try {
        JSON.parse(fs.readFileSync(file, 'utf8'));
        return made.heads.every((sha) => fs.readFileSync(file, 'utf8').includes(sha));
      } catch {
        return false;
      }
    }, true, 'it is made again');
  } finally {
    await worker.stop();
    made.remove();
  }
});
