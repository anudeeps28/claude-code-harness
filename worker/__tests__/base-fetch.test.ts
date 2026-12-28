// get-merged-pr.sh names no base, and after a merge on the code platform this clone's origin/<base> is old until somebody
// fetches it. The worker then fetches it itself, once for each answer (AC7). Every expected answer is written by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { waitingFor } from '../lib/blockers.js';
import { loadFeature } from '../lib/board-files.js';
import { askPrs } from '../lib/branch-prs.js';
import { fetchBase } from '../lib/git-update.js';
import { onLookupAnswer } from '../lib/platform-lookup.js';
import { isMerged, peekProof, proveFeature } from '../lib/proof.js';
import { fetchCommit, readRefs } from '../lib/readers/git-proof.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';
import { cleanup, FIXTURE_TIME } from './helpers.js';
import { branchOf, branchPrs, feature, gitAt, isolateHome, pr, repo, save } from './proof-helpers.js';
import { addOrigin, blockedFeature, eventually, lookupStandIn } from './queue-helpers.js';

isolateHome();

const BRANCH = branchOf('F1');

const projectOf = (folder: string) => ({ id: 'proj', path: folder });
const factsOf = (folder: string) => {
  const facts = loadFeature(folder, 'proj', 'F1').value;
  assert.ok(facts, 'the Feature is read');
  return facts;
};
const prove = (folder: string) => proveFeature(projectOf(folder), factsOf(folder));
const peek = (folder: string) => peekProof(projectOf(folder), factsOf(folder));
const waits = (folder: string) => waitingFor(projectOf(folder), 'F9', readTrackerItems(folder));

// A Feature whose work was squashed into `into` on origin, with GitHub's subject for PR 7. This clone has not fetched
// since. Every fetch of this clone from origin is counted, and can be held or made to fail.
function behind(into = 'main') {
  const folder = repo();
  const head = save(folder, BRANCH, 'S1');
  feature(folder, 'F1', { stories: ['S1'] });
  blockedFeature(folder, 'F9', ['F1']);
  const origin = addOrigin(folder);
  const other = path.join(origin.folder, 'other');
  gitAt(other, ['checkout', '-q', '-B', into, 'origin/main']);
  gitAt(other, ['merge', '-q', '--squash', `origin/${BRANCH}`]);
  // Dated as the stand-in's `mergedAt`: the code platform makes both at the merge.
  gitAt(other, ['commit', '-q', '-m', 'Work (#7)'], Date.parse(FIXTURE_TIME));
  gitAt(other, ['push', '-q', 'origin', into]);

  const at = (name: string): string => path.join(origin.folder, name).split(path.sep).join('/');
  const upload = ['#!/bin/sh', `echo x >> '${at('fetches')}'`, `while [ -f '${at('hold')}' ]; do sleep 0.05; done`,
    `if [ -f '${at('fail')}' ]; then exit 1; fi`, 'exec git upload-pack "$@"', ''];
  fs.writeFileSync(at('upload.sh'), upload.join('\n'), { mode: 0o755 });
  gitAt(folder, ['config', 'remote.origin.uploadpack', `'${at('upload.sh')}'`]);

  return {
    folder,
    head,
    squashed: gitAt(other, ['rev-parse', 'HEAD']),
    ref: (name: string): string => gitAt(folder, ['rev-parse', name]),
    fetches: (): number => (fs.existsSync(at('fetches')) ? fs.readFileSync(at('fetches'), 'utf8').split('\n').filter(Boolean).length : 0),
    hold: (): void => fs.writeFileSync(at('hold'), ''),
    release: (): void => fs.rmSync(at('hold'), { force: true }),
    fail: (): void => fs.writeFileSync(at('fail'), ''),
    dispose: (): void => cleanup(path.dirname(folder), origin.folder),
  };
}

test('AC7 a clone behind origin: the merge is seen with no fetch by anyone else', async () => {
  const made = behind();
  lookupStandIn(made.folder).merged(BRANCH, made.head);
  const main = made.ref('main');
  try {
    assert.equal(made.ref('origin/main'), main, 'companion: origin/main is behind');
    // Merged and not said to be finished: the one that waits goes on waiting (story 6jG5GQRCQP6Hc7H2).
    assert.match(String(await waits(made.folder)), /^Starts after Feature F1 is /);
    assert.equal(made.ref('origin/main'), made.squashed);
    assert.deepEqual([made.ref('main'), gitAt(made.folder, ['status', '--porcelain'])], [main, ''], 'only origin/main has moved');
    assert.equal(isMerged(await peek(made.folder)), true);
    assert.equal(made.fetches(), 1);
  } finally {
    made.dispose();
  }
});

test('AC7 a PR merged into another branch never counts, and the base is fetched once for the answer', async () => {
  const made = behind('release');
  lookupStandIn(made.folder).merged(BRANCH, made.head);
  let told = 0;
  const stop = onLookupAnswer(() => (told += 1));
  try {
    assert.match(String(await waits(made.folder)), /Feature F1|F1/);
    const proof = await prove(made.folder);
    assert.deepEqual([isMerged(proof), proof.unknown], [false, ['S1']]);
    assert.equal(made.fetches(), 1);
    // A board that looks again must not be told again, or it would look for ever.
    const before = told;
    for (let i = 0; i < 3; i += 1) await peek(made.folder);
    assert.deepEqual([told - before, made.fetches()], [0, 1]);
  } finally {
    stop();
    made.dispose();
  }
});

test('AC11 the board does not wait for that fetch, and is told when it is in', async () => {
  const made = behind();
  lookupStandIn(made.folder).merged(BRANCH, made.head);
  made.hold();
  let told = 0;
  let stop: () => void = () => undefined;
  try {
    await askPrs(projectOf(made.folder), BRANCH);
    stop = onLookupAnswer(() => (told += 1));
    // Returns while origin is held: a wait would never end.
    assert.equal(isMerged(await peek(made.folder)), false);
    await eventually(() => (made.fetches() === 1 ? true : undefined), 'the base is being fetched');
    assert.equal(told, 0);
    made.release();
    await eventually(() => (told > 0 ? true : undefined), 'the board is told');
    assert.equal(isMerged(await peek(made.folder)), true);
  } finally {
    stop();
    made.release();
    made.dispose();
  }
});

test('AC7 a fetch of the base that fails is logged and leaves it unknown', async (t) => {
  const made = behind();
  lookupStandIn(made.folder).merged(BRANCH, made.head);
  made.fail();
  const warned: string[] = [];
  t.mock.method(console, 'warn', (text: string) => void warned.push(text));
  try {
    assert.notEqual(await waits(made.folder), null);
    const proof = await prove(made.folder);
    assert.deepEqual([isMerged(proof), proof.unknown], [false, ['S1']]);
    assert.equal(made.fetches(), 1);
    assert.deepEqual(warned.filter((text) => text.includes('main of proj could not be fetched')).length, 1);
  } finally {
    made.dispose();
  }
});

test('AC7 the base is not fetched when get-branch-prs.sh answered, or when no merged PR is listed', async () => {
  const named = behind();
  const none = behind();
  branchPrs(named.folder).set(BRANCH, [pr(7, 'merged', named.head, { base: 'release' })]);
  lookupStandIn(none.folder);
  try {
    for (const made of [named, none]) {
      assert.equal(isMerged(await prove(made.folder)), false);
      assert.equal(made.fetches(), 0);
    }
  } finally {
    named.dispose();
    none.dispose();
  }
});

test('AC7 a start and a proof that fetch the base at once share one fetch', async () => {
  const made = behind();
  made.hold();
  try {
    // Two fetches that run together can fail on the lock of origin/main, and a start would then be refused.
    const both = [fetchBase(made.folder, 'main'), fetchBase(made.folder, 'main')];
    await eventually(() => (made.fetches() > 0 ? true : undefined), 'origin is asked');
    made.release();
    assert.deepEqual((await Promise.all(both)).map((run) => run.code), [0, 0]);
    assert.equal(made.fetches(), 1);
  } finally {
    made.release();
    made.dispose();
  }
});

// What `read` gives, or 'held' when it has not come long before origin's 60 s are over. The wait is only for a failure.
function beforeRelease<T>(read: Promise<T>): Promise<T | 'held'> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'held'>((resolve) => (timer = setTimeout(resolve, 10000, 'held')));
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

test('AC11 ten branches that wait for one held fetch of the base take no turn from the readings', async () => {
  const made = behind();
  const others = Array.from({ length: 9 }, (_, i) => `F${i + 10}`);
  const lookup = lookupStandIn(made.folder);
  for (const fid of others) feature(made.folder, fid, { stories: ['S1'] });
  const fids = ['F1', ...others];
  for (const fid of fids) lookup.merged(branchOf(fid), made.head);
  const peekOf = (fid: string) => {
    const facts = loadFeature(made.folder, 'proj', fid).value;
    assert.ok(facts, `${fid} is read`);
    return peekProof(projectOf(made.folder), facts);
  };
  made.hold();
  try {
    for (const fid of fids) await askPrs(projectOf(made.folder), branchOf(fid));
    for (const fid of fids) assert.notEqual(await beforeRelease(peekOf(fid)), 'held', `the look at ${fid} waited for origin`);
    await eventually(() => (made.fetches() === 1 ? true : undefined), 'the base is being fetched');
    // The first reading goes behind everything already in line, the next ones behind what that let in.
    for (let i = 0; i < 3; i += 1) assert.notEqual(await beforeRelease(readRefs(made.folder)), 'held', `reading ${i} waited for origin`);
    assert.equal(made.fetches(), 1, 'one fetch for the folder and base');
  } finally {
    made.release();
    await eventually(async () => ((await peekOf('F1')).there.length === 1 ? true : undefined), 'the fetch is in');
    made.dispose();
  }
});

test('AC11 held fetches of single commits take no turn from the readings', async () => {
  const made = behind();
  made.hold();
  // Commits that nobody has, so that each is asked of origin.
  const shas = Array.from({ length: 10 }, (_, i) => String(i).repeat(40));
  const all = Promise.all(shas.map((sha) => fetchCommit(made.folder, sha, 60000)));
  try {
    await eventually(() => (made.fetches() > 0 ? true : undefined), 'origin is asked');
    for (let i = 0; i < 3; i += 1) assert.notEqual(await beforeRelease(readRefs(made.folder)), 'held', `reading ${i} waited for origin`);
  } finally {
    made.release();
    await all;
    made.dispose();
  }
});

test('AC7 the fetch of the base leaves FETCH_HEAD, the local branch, the index and the working tree as they were', async () => {
  const made = behind();
  const at = (name: string): string => path.join(made.folder, '.git', name);
  fs.writeFileSync(at('FETCH_HEAD'), "the person's own last fetch\n");
  const state = (): readonly string[] => [
    fs.readFileSync(at('FETCH_HEAD'), 'utf8'), fs.readFileSync(at('index')).toString('base64'), made.ref('main'),
    fs.readdirSync(made.folder).sort().join(' '), gitAt(made.folder, ['--no-optional-locks', 'status', '--porcelain']),
  ];
  try {
    const before = state();
    assert.equal((await fetchBase(made.folder, 'main')).code, 0);
    assert.equal(made.ref('origin/main'), made.squashed, 'companion: the fetch brought the merge');
    assert.deepEqual(state(), before);
  } finally {
    made.dispose();
  }
});
