// "Is it finished?": when a card asks it, what it says, and who it names once it is not finished after all (story
// 6jG5GQRCQP6Hc7H2: AC1, AC2, AC3, AC7, AC8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  answerIds, askCard, asking, cardWhen, closeTask, DAY_MS, heartbeat, mergedFeature, named, sayYes, waiter, words,
} from './finished-helpers.js';
import { branchOf, branchPrs, feature, mergeCommit, pr, save, squash, worktree } from './proof-helpers.js';
import { built, queue, queueItems } from './queue-helpers.js';
import { runProject, startRig, writeFeature, writeTask } from './run-helpers.js';
import { isAlive } from './stub.js';

const reasonOf = async (port: number, fid: string): Promise<string> =>
  String((await queueItems(port)).find((i) => i.fid === fid)?.reason);

// A Feature of five stories, three of them merged.
function threeOfFive(project: string, fid: string): void {
  const stories = [1, 2, 3, 4, 5].map((n) => `${fid}-${n}`);
  writeTask(project, fid, `Feature ${fid}`);
  feature(project, fid, { stories });
  const saves = stories.slice(0, 3).map((sid) => save(project, branchOf(fid), sid));
  mergeCommit(project, saves[2] as string);
  worktree(project, branchOf(fid));
}

test('AC1 three merged and nobody at work asks about the 2 stories left', async () => {
  const project = runProject('proj', {});
  // B1 has a waiter and a session last heard 31 minutes ago; B2 has no waiter; B3 is parked and B4 in line; B5's run was
  // paused; B6's session was heard 29 minutes ago.
  for (const fid of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) threeOfFive(project, fid);
  heartbeat(project, 'B1', 31);
  heartbeat(project, 'B6', 29);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  // No build may start, so that B4 stays in line.
  const rig = await startRig({ stub: { hold: true }, settings: { allowCommitPush: false }, projects: { proj: project } });
  let next: Awaited<ReturnType<typeof rig.again>> | undefined;
  try {
    await rig.worker.stop();
    const items = [{ project: 'proj', fid: 'B3', parked: true }, { project: 'proj', fid: 'B4' }, { project: 'proj', fid: 'F2' }];
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items }));
    const paused = { project: 'proj', fid: 'B5', run: '00000000-0000-4000-8000-000000000005', pid: 2 ** 30, state: 'ended', control: 'paused' };
    fs.writeFileSync(path.join(rig.home, 'runs.json'), JSON.stringify({ runs: [paused] }));
    next = await rig.again();
    const port = next.port;

    const card = await asking(port, 'B1');
    assert.deepEqual([card.column, card.lane], ['needsYou', 'running']);
    assert.match(card.line, /^3 of 5 merged/);
    assert.match(words(card), /2 stories left/);
    for (const sid of ['B1-4', 'B1-5']) assert.ok(words(card).includes(`Story ${sid}`), `it names ${sid}: ${words(card)}`);
    assert.deepEqual(card.need?.answers.map((a) => [a.id, a.label]),
      [['yes', 'Yes, finished without them'], ['more', 'No, they are still to come']]);
    assert.match(await reasonOf(port, 'F2'), /^Starts after Feature B1 is /);
    assert.equal(rig.stub.runs().length, 0, 'nothing is started');

    assert.match(words(await asking(port, 'B2')), /2 stories left/, 'asked with no Feature waiting too');
    assert.match(words(await asking(port, 'B5')), /2 stories left/, 'a paused build is nobody at work');
    for (const fid of ['B3', 'B4']) {
      const quiet = await askCard(port, fid);
      assert.notEqual(quiet.need?.kind, 'finished', `${fid} waits in Up next and is not asked about`);
    }
    const worked = await askCard(port, 'B6');
    assert.deepEqual([worked.column, worked.need], ['running', null], 'heard 29 minutes ago: somebody works on it');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

// Each way the app cannot tell, what makes it so, and the word of the plan's own name for it that the card must say.
const CAUSES: ReadonlyArray<readonly [string, RegExp, (project: string, fid: string) => void]> = [
  ['a skipped story', /skip/i, (project, fid) => {
    feature(project, fid, { stories: [`${fid}-1`, `${fid}-2`], skipped: [`${fid}-2`] });
    mergeCommit(project, save(project, branchOf(fid), `${fid}-1`));
  }],
  ['a story with no save', /\bsave/i, (project, fid) => {
    feature(project, fid, { stories: [`${fid}-1`, `${fid}-2`], says: { [`${fid}-2`]: 'committed' } });
    mergeCommit(project, save(project, branchOf(fid), `${fid}-1`));
  }],
  ['a commit after the merge', /commit/i, (project, fid) => {
    feature(project, fid, { stories: [`${fid}-1`] });
    mergeCommit(project, save(project, branchOf(fid), `${fid}-1`));
    save(project, branchOf(fid), null);
  }],
  ['a PR whose last commit cannot be fetched', /\bPR\b|#41/, (project, fid) => {
    feature(project, fid, { stories: [`${fid}-1`] });
    save(project, branchOf(fid), `${fid}-1`);
    squash(project, branchOf(fid));
    branchPrs(project).set(branchOf(fid), [pr(41, 'merged', '0123456789abcdef0123456789abcdef01234567')]);
  }],
  ['a project that is no git repository', /\bgit\b/i, (project, fid) => {
    feature(project, fid, { stories: [`${fid}-1`], commits: { [`${fid}-1`]: 'abc1234' } });
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  }],
];

test('AC2 what cannot be told is asked', async (t) => {
  const said: string[] = [];
  for (const [cause, word, make] of CAUSES) {
    await t.test(cause, async () => {
      const project = runProject('proj', {});
      branchPrs(project);
      writeTask(project, 'B1', 'Feature B1');
      make(project, 'B1');
      waiter(project, 'F2', 'Dark mode', ['B1']);
      const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
      try {
        const card = await asking(rig.worker.port, 'B1');
        assert.equal(card.column, 'needsYou');
        assert.match(words(card), word, `the card says which: ${words(card)}`);
        assert.ok(answerIds(card).includes('yes'), 'it offers the Yes');
        assert.match((await askCard(rig.worker.port, 'F2')).status, /^Starts after Feature B1 is /);
        said.push(words(card));
      } finally {
        await rig.dispose();
      }
    });
  }
  assert.equal(new Set(said).size, CAUSES.length, `each cause has its own words: ${said.join(' | ')}`);
});

test('AC3 a merged Feature that another waits for asks if it is finished', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Feature 2', ['B1']);
  mergedFeature(project, 'B2', 'Feature 3', ['three-1']);
  waiter(project, 'W1', 'Light mode', ['B2']);
  waiter(project, 'W2', 'Search', ['B2']);
  waiter(project, 'W3', 'Dark mode', ['B2']);
  const unapproved = path.join(project, 'tasks', 'features', 'W3', 'feature-state.md');
  fs.writeFileSync(unapproved, fs.readFileSync(unapproved, 'utf8').replace('plan-approved: yes', 'plan-approved: no'));
  branchPrs(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const card = await asking(rig.worker.port, 'B1');
    assert.deepEqual([card.column, card.lane], ['needsYou', 'merged']);
    assert.equal(card.need?.text, 'Feature 1 is merged. Is it finished?');
    assert.deepEqual(card.need?.answers.map((a) => [a.id, a.label]),
      [['yes', 'Yes, start Feature 2'], ['more', 'No, I want to add more']]);
    assert.equal(card.need?.ids.length, 1);

    const several = await asking(rig.worker.port, 'B2');
    assert.equal(several.need?.text, 'Feature 3 is merged. Is it finished?');
    assert.equal(several.need?.answers[0]?.label, 'Yes, start the 3 that wait');
    assert.ok(words(several).includes('Dark mode also needs its plan approved'), words(several));
  } finally {
    await rig.dispose();
  }
});

// Three merged Features that nobody waits for: B1 no other names; B2 only one that has started and one whose task is
// closed, names; B1 and B2 were merged two days ago, B3 just now.
function nobodyWaits(): string {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1'], Date.now() - 2 * DAY_MS);
  mergedFeature(project, 'B2', 'Feature 2', ['two-1'], Date.now() - 2 * DAY_MS);
  mergedFeature(project, 'B3', 'Feature 3', ['three-1']);
  waiter(project, 'S1', 'Started one', ['B2']);
  worktree(project, 'feature/S1-live');
  waiter(project, 'C1', 'Closed one', ['B2']);
  closeTask(project, 'C1');
  branchPrs(project);
  return project;
}

test('AC7 with nobody waiting it just goes to Merged', async () => {
  const rig = await startRig({ stub: { hold: true }, projects: { proj: nobodyWaits() } });
  try {
    for (const [fid, column] of [['B1', 'completed'], ['B2', 'completed'], ['B3', 'merged']] as const) {
      const card = await cardWhen(rig.worker.port, fid, `${fid} is ${column}`, (c) => c.column === column);
      assert.equal(card.need, null, `${fid} asks nothing`);
    }
  } finally {
    await rig.dispose();
  }
});

test('AC7 with one Feature waiting, the same merged card asks', async () => {
  const project = nobodyWaits();
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const card = await asking(rig.worker.port, 'B1');
    assert.deepEqual([card.column, card.lane], ['needsYou', 'completed'], 'asked, also two days after the merge');
  } finally {
    await rig.dispose();
  }
});

test('AC8 a story added after a Yes names the Feature that has started', async () => {
  const project = runProject('proj', {});
  const five = ['one-1', 'one-2', 'one-3', 'one-4', 'one-5'];
  mergedFeature(project, 'B1', 'Feature 1', five);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  waiter(project, 'F3', 'Third one', ['B1']);
  // B2 has a story left, and one that a terminal session builds names it.
  writeTask(project, 'B2', 'Feature B2');
  feature(project, 'B2', { stories: ['two-1', 'two-2'] });
  mergeCommit(project, save(project, branchOf('B2'), 'two-1'));
  writeFeature(project, 'F4');
  writeTask(project, 'F4');
  const task = path.join(project, 'tasks', 'issues', 'F4.md');
  fs.writeFileSync(task, fs.readFileSync(task, 'utf8').replace('blocked_by: []', 'blocked_by: [B2]'));
  named(project, 'F4', 'Terminal one');
  worktree(project, 'feature/F4-live');
  branchPrs(project);
  // One slot: the third stays in line behind Dark mode.
  const rig = await startRig({ stub: { hold: true, stayAlive: true }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    await queue(rig, 'proj', 'F3');
    await sayYes(port, 'B1');
    const run = await built(rig, 'F2');
    assert.ok(isAlive(run.pid), 'Dark mode has started');

    worktree(project, branchOf('B1'));
    feature(project, 'B1', { stories: [...five, 'one-6'] });
    named(project, 'B1', 'Feature 1');
    heartbeat(project, 'B1', 0);

    const card = await cardWhen(port, 'B1', 'Feature 1 is in Running again', (c) => c.column === 'running');
    assert.deepEqual(card.started, [{ project: 'proj', fid: 'F2', title: 'Dark mode', canPause: true }]);
    assert.equal(card.line, '5 of 6 merged · Dark mode has started already');
    assert.deepEqual([card.lane, card.need], ['running', null]);
    assert.ok(isAlive(run.pid), 'nothing was pressed: Dark mode runs on');
    assert.equal((await askCard(port, 'F2')).control, null);
    assert.match(await reasonOf(port, 'F3'), /^Starts after Feature 1 is /, 'the one that was only in line waits again');

    const other = await askCard(port, 'B2');
    assert.deepEqual(other.started, [{ project: 'proj', fid: 'F4', title: 'Terminal one', canPause: false }]);
  } finally {
    await rig.dispose();
  }
});
