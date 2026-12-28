// The feature line of the detail: plan gate, each story, review panel, Prove it, PR (story 6jFMvcxCQQRv25q2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FeatureFacts } from '../lib/board-files.js';
import type { BoardCard } from '../lib/board-types.js';
import { featureLine } from '../lib/feature-line.js';
import type { Proof } from '../lib/proof.js';
import { git } from './helpers.js';
import type { Worker } from './helpers.js';
import { cleanAll, startOn } from './detail-helpers.js';
import { asking, cardWhen, sayYes } from './finished-helpers.js';
import { cardOf } from './queue-helpers.js';
import { runDetail, runRepo, saveStory, TITLES, writeState } from './run-screen-helpers.js';
import type { LineEntry } from './run-screen-helpers.js';

const PENDING = 'status=pending';

async function lineOf(worker: Worker): Promise<readonly LineEntry[]> {
  const line = (await runDetail(worker)).featureLine;
  assert.ok(Array.isArray(line), 'the detail has a featureLine');
  assert.equal(line.length, TITLES.length + 4, `plan gate, ${TITLES.length} stories, panel, Prove it, PR: ${JSON.stringify(line)}`);
  return line;
}

const states = (line: readonly LineEntry[]) => line.map((e) => e.state);

async function onRepo(run: (folder: string, worker: Worker) => Promise<void>): Promise<void> {
  const folder = runRepo();
  const { worker, home } = await startOn(folder);
  try {
    await run(folder, worker);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
}

test('AC1 plan gate, stories, panel, Prove it, PR, in order with states', async () => {
  await onRepo(async (folder, worker) => {
    const sha = saveStory(folder, 'S1');
    writeState(folder, { stories: [`status=committed commit=${sha}`, 'status=running step=code', PENDING] });
    const line = await lineOf(worker);
    assert.deepEqual(states(line), ['done', 'done', 'live', 'todo', 'gate', 'gate', 'gate']);
    const [gate, first, second, third, panel, prove, pr] = line as LineEntry[];
    assert.equal(gate!.label, 'Plan gate');
    for (const [i, story] of [first!, second!, third!].entries()) assert.ok(story.label.includes(TITLES[i]!), `${story.label} names ${TITLES[i]}`);
    assert.match(panel!.label, /review/i);
    assert.equal(prove!.label, 'Prove it');
    assert.equal(pr!.label, 'PR');
    assert.equal(first!.sub, sha, "a committed story's sub is its short commit");
    assert.equal(second!.sub, 'writing code', "a running story's sub is its step in words");
    assert.match(third!.sub, /next/i);
    assert.equal(new Set(line.map((e) => e.key)).size, line.length, 'each entry has a key of its own');

    // The step words follow the saved step.
    writeState(folder, { stories: [`status=committed commit=${sha}`, 'status=running step=tests', PENDING] });
    assert.equal((await lineOf(worker))[2]!.sub, 'writing tests');
  });
});

test('AC1 a question and a stuck story are told apart in state and words', async () => {
  await onRepo(async (folder, worker) => {
    const sha = saveStory(folder, 'S1');
    writeState(folder, { stories: [`status=committed commit=${sha}`, 'status=running step=code', PENDING], question: 'Which way?' });
    const asked = (await lineOf(worker))[2]!;
    assert.equal(asked.state, 'ask');
    assert.match(asked.sub, /question/i);

    writeState(folder, { stories: [`status=committed commit=${sha}`, 'status=stuck step=tests', 'status=held'] });
    const line = await lineOf(worker);
    assert.deepEqual(states(line).slice(1, 4), ['done', 'stuck', 'todo']);
    assert.match(line[2]!.sub, /stuck/i);
  });
});

test('AC1 a plan that waits at its gate has the gate asking and nothing done', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { approved: false, phase: 'planning', stories: [PENDING, PENDING, PENDING] });
    assert.deepEqual(states(await lineOf(worker)), ['ask', 'todo', 'todo', 'todo', 'gate', 'gate', 'gate']);
  });
});

test('AC1 Prove it is not done when only the panel is', async () => {
  await onRepo(async (folder, worker) => {
    const stories = ['S1', 'S2', 'S3'].map((sid) => `status=committed commit=${saveStory(folder, sid)}`);
    // The panel is at work, every check of it reported: Prove it has not begun.
    writeState(folder, { phase: 'reviewing', stories, checks: 8 });
    assert.deepEqual(states(await lineOf(worker)).slice(4), ['live', 'gate', 'gate']);

    // Between the panel and the PR: Prove it is on, and is not done.
    writeState(folder, { phase: 'testing', stories, checks: 8 });
    assert.deepEqual(states(await lineOf(worker)).slice(4), ['done', 'live', 'gate']);
  });
});

test('AC1 an open PR and a merged one', async () => {
  await onRepo(async (folder, worker) => {
    const stories = ['S1', 'S2', 'S3'].map((sid) => `status=committed commit=${saveStory(folder, sid)}`);
    writeState(folder, { phase: 'shipping', stories, checks: 8, log: ['event=pr-opened phase=shipping detail="PR #102"'] });
    const open = await lineOf(worker);
    assert.deepEqual(states(open).slice(1), ['done', 'done', 'done', 'done', 'done', 'pr']);
    assert.match(open[6]!.sub, /#102/);

    git(folder, ['checkout', '-q', 'main']);
    git(folder, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature/F1-x']);
    assert.deepEqual(states(await lineOf(worker)), ['done', 'done', 'done', 'done', 'done', 'done', 'done']);
  });
});

test("AC1 a story's state comes from git, as the board card's bar does", async () => {
  await onRepo(async (folder, worker) => {
    const sha = saveStory(folder, 'S1');
    // The files still call the saved story pending.
    writeState(folder, { stories: [PENDING, 'status=running step=code', PENDING] });
    const first = (await lineOf(worker))[1]!;
    assert.equal(first.state, 'done');
    assert.equal(first.sub, sha);
    const card = await cardOf(worker.port, 'proj', 'F1');
    assert.equal((card as unknown as { stories: { bar: string }[] }).stories[0]!.bar, 'done', 'the card agrees');
  });
});

test('AC1 a terminal build with no folder of its own is shown as its card has it: nothing is at work', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { ownFolder: false, stories: ['status=running step=code', PENDING, PENDING] });
    const card = (await cardOf(worker.port, 'proj', 'F1')) as unknown as { status: string; column: string };
    assert.deepEqual([card.column, card.status], ['upNext', 'Approved · not in Up next'], 'the card, as it is');
    const detail = await runDetail(worker);
    assert.deepEqual(detail.featureLine!.filter((e) => e.state === 'live'), [], 'no live story');
    assert.deepEqual(detail.agents!.filter((a) => a.state === 'live'), [], 'no live agent');
  });
});

test('AC1 with a story still to be built, the review panel and Prove it are to do again', async () => {
  await onRepo(async (folder, worker) => {
    const stories = ['S1', 'S2'].map((sid) => `status=committed commit=${saveStory(folder, sid)}`);
    git(folder, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature/F1-x']);
    // A story was added after the merge and no build of it is on: the branch has no folder, and the files still name
    // the phase the earlier work ended in.
    git(folder, ['worktree', 'remove', '--force', `${folder}-wt`]);
    writeState(folder, { ownFolder: false, phase: 'shipping', stories: [...stories, PENDING], checks: 8 });
    const line = await lineOf(worker);
    assert.deepEqual(states(line).slice(3), ['todo', 'gate', 'gate', 'gate']);
    assert.deepEqual(line.slice(4, 6).map((e) => e.sub), ['whole branch', 'real system']);
  });
});

test('AC1 a story that the Yes left out reads "left out"', async () => {
  await onRepo(async (folder, worker) => {
    const stories = ['S1', 'S2'].map((sid) => `status=committed commit=${saveStory(folder, sid)}`);
    git(folder, ['merge', '-q', '--no-ff', '-m', 'merge', 'feature/F1-x']);
    writeState(folder, { stories: [...stories, PENDING], ageMinutes: 90 });
    await asking(worker.port, 'F1');
    await sayYes(worker.port, 'F1');
    await cardWhen(worker.port, 'F1', 'merged on the Yes', (card) => card.lane === 'merged');
    const line = await lineOf(worker);
    assert.deepEqual([line[3]!.state, line[3]!.sub], ['todo', 'left out']);
    assert.deepEqual(states(line).slice(4), ['done', 'done', 'done']);
  });
});

test('AC1 a card in Up next shows no story as being built, also while its run is moving', () => {
  const line = featureLine({
    facts: {
      state: { header: { phase: 'planning' }, stories: [{ sid: 'S1', status: 'running', step: 'code' }] }, log: [], checksDone: 0,
    } as unknown as FeatureFacts,
    commits: [],
    card: { lane: 'upNext', stories: [{ sid: 'S1', title: 'Add alpha', bar: 'inProgress' }] } as unknown as BoardCard,
    proof: { openPr: null } as unknown as Proof,
    run: { merged: false, leftOut: false, inPr: false, moving: true, halted: null, asks: null },
  });
  assert.deepEqual([line[1]!.state, line[1]!.sub], ['todo', 'not running']);
});
