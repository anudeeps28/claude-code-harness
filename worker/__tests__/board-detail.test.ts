// The board and the Feature detail say the same of each story (story 6jG5GQMCRg2xXqGR, review: AC5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { request } from './helpers.js';
import {
  branchOf, branchPrs, feature, isolateHome, localWorker, pr, repo, save, settles, shownCard, worktree,
} from './proof-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');
const RUN = { project: 'proj', fid: 'F1', run: '00000000-0000-4000-8000-000000000001', pid: 999999, state: 'ended' };

// S1 is saved on the branch, S2 is not.
function halfBuilt(): { readonly folder: string; readonly head: string } {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  feature(folder, 'F1', { stories: ['S1', 'S2'] });
  return { folder, head };
}

// The card's bars and the detail's statuses, against what each is to be.
async function agree(folder: string, run: Readonly<Record<string, unknown>>, bars: readonly string[], statuses: readonly string[]) {
  const worker = await localWorker({ proj: folder });
  try {
    fs.writeFileSync(path.join(worker.home, 'runs.json'), JSON.stringify({ runs: [{ ...RUN, ...run }] }));
    await settles(async () => {
      const card = await shownCard(worker.port, 'proj', 'F1');
      const reply = await request(worker.port, 'GET', '/api/features/proj/F1');
      assert.equal(reply.status, 200, reply.text);
      const detail = reply.json as { stories: ReadonlyArray<{ status: string }> };
      return { bars: card.stories.map((s) => s.bar), statuses: detail.stories.map((s) => s.status) };
    }, { bars, statuses }, 'the card and the detail');
  } finally {
    await worker.dispose();
  }
}

test('AC5 a Feature the app planned and a terminal builds: card and detail show the next story in progress', async () => {
  const { folder } = halfBuilt();
  worktree(folder, BRANCH);
  branchPrs(folder);
  await agree(folder, { kind: 'plan', reached: true }, ['done', 'inProgress'], ['committed', 'running']);
});

test('AC5 an ended build with its PR open, no folder and no slot: neither shows a story in progress', async () => {
  const { folder, head } = halfBuilt();
  branchPrs(folder).set(BRANCH, [pr(41, 'open', head)]);
  await agree(folder, {}, ['done', 'empty'], ['committed', 'pending']);
});
