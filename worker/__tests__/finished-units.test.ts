// The parts of "Is it finished?" that are told apart without a worker: the route's time limit, the card that cannot be
// read after a save, the words for each cause and the one log line for a file that cannot be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { ASKED } from '../lib/board-types.js';
import type { BoardCard } from '../lib/board-types.js';
import { readFinished } from '../lib/finished-file.js';
import { createFinishedRoutes } from '../lib/finished-routes.js';
import { causeOf } from '../lib/finished-words.js';
import type { Proof } from '../lib/proof.js';
import { mergedFeature } from './finished-helpers.js';
import { tempHome } from './helpers.js';
import { isolateHome } from './proof-helpers.js';
import { runProject } from './run-helpers.js';
import { writeProjectsFile } from './sse.js';

isolateHome();

interface Sent {
  status?: number;
}

// One press of Yes on proj/B1, with `card` standing for the board and `limit` for the route's time.
async function pressed(card: () => Promise<BoardCard | undefined>, limit: number) {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  const sent: Sent = {};
  const res = {
    writeHead: (status: number) => ({ ...res, ...(sent.status = status, {}) }), setHeader: () => undefined, end: () => undefined,
  };
  const around = { scheduler: { runEnded: () => undefined } as never, card, changed: () => undefined };
  const request = { res: res as unknown as ServerResponse, home, method: 'POST', rest: 'proj/B1/finished', query: new URLSearchParams('need=x') };
  const done = createFinishedRoutes(limit)(request, around);
  return { done, sent, file: path.join(home, 'finished.json') };
}

const asked = {
  need: { kind: 'finished', ids: ['x'], [ASKED]: { stories: ['one-1'], leftOut: [], without: [], tips: [], pr: 0, prListed: true, logPrs: 0 } },
} as unknown as BoardCard;

test('C6 a question that takes too long saves nothing and says so', async () => {
  const { done, file } = await pressed(() => new Promise(() => undefined), 200);
  await assert.rejects(done, (error: { status?: number; message: string }) => {
    assert.equal(error.status, 503);
    assert.equal(error.message, 'GitHub is slow to answer, so nothing was saved. Press again.');
    return true;
  });
  assert.equal(fs.existsSync(file), false);
});

test('R8 a card that cannot be read after the save still answers 202', async () => {
  let reads = 0;
  const { done, sent, file } = await pressed(async () => {
    reads += 1;
    if (reads > 1) throw new Error('sample: the board cannot be read');
    return asked;
  }, 10_000);
  assert.equal(await done, true);
  assert.equal(sent.status, 202);
  assert.ok(fs.existsSync(file));
});

test('R2 each reason why it cannot be told has its own words', () => {
  const facts = { fid: 'B1', state: { header: {}, stories: [] } } as never;
  const proof = (more: object): Proof => ({ saves: new Map(), allRead: false, unknown: [], landed: [], ...more }) as unknown as Proof;
  const said = [['base', /base branch main is missing or cannot be read/], ['branch', /branch name .* cannot be used/],
    ['commit', /git could not check a commit/], ['pr', /merged PR cannot be confirmed on main/]] as const;
  for (const [why, words] of said) assert.match(causeOf(facts, proof({ why }), []) ?? '', words, why);
});

test('R21 a finished.json that cannot be read is logged once, and again when it changes', (t) => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'finished.json');
  const warned = t.mock.method(console, 'warn', () => undefined);
  fs.writeFileSync(file, '{ not json');
  readFinished(home);
  readFinished(home);
  assert.equal(warned.mock.callCount(), 1);
  fs.writeFileSync(file, '{"answers": 3}');
  readFinished(home);
  assert.equal(warned.mock.callCount(), 2);
});
