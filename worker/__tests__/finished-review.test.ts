// When a Yes counts and what the card says, from the review of story 6jG5GQRCQP6Hc7H2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askCard, asking, cardWhen, mergedFeature, named, press, sayYes, waiter, words } from './finished-helpers.js';
import { branchOf, branchPrs, feature, gitAt, mergeCommit, pr, prOpened, save, stateFile } from './proof-helpers.js';
import { request } from './helpers.js';
import { built, lookupStandIn, queue, runOf } from './queue-helpers.js';
import type { Rig } from './run-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import { openEvents, waitFor } from './sse.js';

type Worker = Awaited<ReturnType<Rig['again']>>;

// A worker over `project`, and what starts the next one on the same home: it asks the code platform again.
async function over(project: string, run: (rig: Rig, port: () => number, again: () => Promise<void>) => Promise<void>): Promise<void> {
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let next: Worker | undefined;
  try {
    const again = async () => {
      await (next ?? rig.worker).stop();
      next = await rig.again();
    };
    await run(rig, () => (next ?? rig.worker).port, again);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
}

const tipOf = (project: string, fid: string): string => gitAt(project, ['rev-parse', branchOf(fid)]);
const merged = (card: { readonly column: string }): boolean => card.column === 'merged' || card.column === 'completed';

// Story a is on main, story b was skipped, the log names a PR.
function skippedWithLoggedPr(): string {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a', 'b'], skipped: ['b'], log: [prOpened(7)] });
  mergeCommit(project, save(project, branchOf('B1'), 'a'));
  waiter(project, 'F2', 'Dark mode', ['B1']);
  return project;
}

function mergedOnly(project: string): void {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'get-merged-pr.sh'), "#!/bin/bash\necho '[]'\n", { mode: 0o755 });
}

test("C1 a Yes holds where the log's PR could not be confirmed when it was given", async (t) => {
  const setups = {
    'no code platform': (project: string) => branchPrs(project).none(),
    'a script that lists merged PRs only': mergedOnly,
    'a failing lookup': (project: string) => branchPrs(project).fail(true),
  };
  for (const [name, setUp] of Object.entries(setups)) {
    await t.test(name, async () => {
      const project = skippedWithLoggedPr();
      setUp(project);
      await over(project, async (rig, port, again) => {
        await queue(rig, 'proj', 'F2');
        await sayYes(port(), 'B1');
        await cardWhen(port(), 'B1', 'B1 is merged', merged);
        if (name === 'a failing lookup') {
          branchPrs(project).fail(false);
          await again();
        }
        await built(rig, 'F2');
      });
    });
  }
});

test('C1 a PR the log names after the Yes ends it', async () => {
  const project = skippedWithLoggedPr();
  branchPrs(project).none();
  await over(project, async (_rig, port) => {
    await sayYes(port(), 'B1');
    await cardWhen(port(), 'B1', 'B1 is merged', merged);
    const log = path.join(path.dirname(stateFile(project, 'B1')), 'progress.log');
    fs.appendFileSync(log, `[harness] ts=${new Date().toISOString()} feature=B1 ${prOpened(8)}\n`);
    await cardWhen(port(), 'B1', 'B1 is in its PR', (c) => c.lane === 'inPr');
  });
});

test('C2 a Yes ends when main no longer holds the work', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  await over(project, async (rig, port) => {
    await sayYes(port(), 'B1');
    gitAt(project, ['reset', '-q', '--hard', 'HEAD~1']);
    await queue(rig, 'proj', 'F2');
    const card = await askCard(port(), 'B1');
    assert.ok(!merged(card), `B1 is not merged: ${card.column}`);
    assert.equal(runOf(rig, 'F2'), undefined, 'nothing starts');
  });
});

// Story a is on main and story b was skipped, so its PRs are asked about also after a Yes.
function skippedOne(project: string, fid: string, name: string): void {
  writeTask(project, fid, `${name} feature`);
  feature(project, fid, { stories: [`${fid}-a`, `${fid}-b`], skipped: [`${fid}-b`] });
  mergeCommit(project, save(project, branchOf(fid), `${fid}-a`));
  waiter(project, `F-${fid}`, `After ${name}`, [fid]);
}

test('R3 a commit, an open PR and a newer merged PR each end a Yes', async () => {
  const project = runProject('proj', {});
  const platform = branchPrs(project);
  for (const [fid, name] of [['B1', 'Commit'], ['B2', 'Open'], ['B3', 'Newer']] as const) skippedOne(project, fid, name);
  platform.set(branchOf('B3'), [pr(9, 'merged', tipOf(project, 'B3'))]);
  await over(project, async (_rig, port, again) => {
    for (const fid of ['B1', 'B2', 'B3']) await sayYes(port(), fid);
    for (const fid of ['B1', 'B2', 'B3']) await cardWhen(port(), fid, `${fid} is merged`, merged);
    save(project, branchOf('B1'), null, Date.now());
    platform.set(branchOf('B2'), [pr(10, 'open', tipOf(project, 'B2'))]);
    platform.set(branchOf('B3'), [pr(9, 'merged', tipOf(project, 'B3')), pr(11, 'merged', tipOf(project, 'B3'))]);
    await again();
    await cardWhen(port(), 'B1', 'the new commit ends it', (c) => !merged(c));
    await cardWhen(port(), 'B2', 'the open PR ends it', (c) => c.lane === 'inPr');
    await asking(port(), 'B3');
  });
});

test('C3 a stuck story with work on main does not hide the question', async () => {
  const project = runProject('proj', {});
  for (const fid of ['B1', 'B2']) {
    writeTask(project, fid, `Feature ${fid}`);
    feature(project, fid, { stories: [`${fid}-a`, `${fid}-b`], says: { [`${fid}-b`]: 'stuck step=code' } });
  }
  mergeCommit(project, save(project, branchOf('B1'), 'B1-a'));
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  await over(project, async (rig, port) => {
    await queue(rig, 'proj', 'F2');
    const card = await asking(port(), 'B1');
    assert.match(words(card), /Story B1-b is stuck\./);
    assert.equal((await askCard(port(), 'B2')).need?.kind, 'stuck', 'with nothing on main it stays stuck');
    await sayYes(port(), 'B1');
    await built(rig, 'F2');
  });
});

test('C4 nothing is asked while the first lookup is on', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const platform = branchPrs(project);
  platform.set(branchOf('B1'), [pr(9, 'open', tipOf(project, 'B1'))]);
  platform.slow(3);
  await over(project, async (_rig, port) => {
    assert.equal((await askCard(port(), 'B1')).need, null, 'the answer is still to come');
    await cardWhen(port(), 'B1', 'B1 is in its PR', (c) => c.lane === 'inPr');
  });
});

test('C4 while GitHub cannot be asked the card says so, under the same id', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const platform = branchPrs(project);
  platform.fail(true);
  await over(project, async (_rig, port, again) => {
    const offline = await asking(port(), 'B1');
    assert.equal(offline.need?.text, 'Is Feature 1 finished? The app cannot tell.');
    assert.equal(offline.need?.body,
      'GitHub could not be asked, so the app cannot tell whether a PR of it is still open. What waits starts once GitHub answers.');
    platform.fail(false);
    await again();
    const online = await cardWhen(port(), 'B1', 'GitHub has answered', (c) => c.need?.text === 'Feature 1 is merged. Is it finished?');
    assert.deepEqual(online.need?.ids, offline.need?.ids);
  });
});

test('C5 a Yes given while the PRs were unknown survives the old merged PR', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const platform = branchPrs(project);
  platform.fail(true);
  await over(project, async (rig, port, again) => {
    await sayYes(port(), 'B1');
    platform.fail(false);
    platform.set(branchOf('B1'), [pr(9, 'merged', tipOf(project, 'B1'))]);
    await again();
    assert.equal((await request(port(), 'POST', '/api/features/proj/F2/start')).status, 202);
    await built(rig, 'F2');
    assert.ok(merged(await askCard(port(), 'B1')), 'it is not asked again');
  });
});

test('C9 the card that waits gets a live event on the Yes', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  await over(project, async (rig, port) => {
    await queue(rig, 'proj', 'F2');
    const asked = await asking(port(), 'B1');
    const events = await openEvents(port());
    try {
      await press(port(), 'B1', 'finished', asked.need?.ids[0] ?? '');
      await waitFor(() => events.parser.frames.find((f) => f.event === 'feature' && (f.data as { fid: string }).fid === 'F2'),
        10_000, 'a feature event for F2');
    } finally {
      events.close();
    }
  });
});

test('R1 after a Yes on what cannot be told, no story is counted as left out', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a', 'b'], says: { b: 'committed' } });
  mergeCommit(project, save(project, branchOf('B1'), 'a'));
  named(project, 'B1', 'Feature B1');
  branchPrs(project);
  await over(project, async (_rig, port) => {
    await sayYes(port(), 'B1');
    const card = await cardWhen(port(), 'B1', 'B1 is merged', merged);
    assert.match(card.line, /^Merged .* · you said it is finished$/);
  });
});

test('R2 a missing base and an unusable branch name are each said', async () => {
  const project = runProject('proj', {});
  const causes = [['B1', /^base: .*$/m, 'base: no-such-branch', /base branch no-such-branch is missing or cannot be read/],
    ['B2', /^feature-branch: .*$/m, 'feature-branch: -x', /branch name in its feature-state\.md cannot be used/]] as const;
  for (const [fid, line, put] of causes) {
    writeTask(project, fid, `Feature ${fid}`);
    feature(project, fid, { stories: [`${fid}-1`], says: { [`${fid}-1`]: 'committed' } });
    mergeCommit(project, save(project, branchOf(fid), `${fid}-other`));
    const state = stateFile(project, fid);
    fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace(line, put));
    waiter(project, `F-${fid}`, `After ${fid}`, [fid]);
  }
  branchPrs(project);
  await over(project, async (_rig, port) => {
    for (const [fid, , , said] of causes) assert.match(words(await asking(port(), fid)), said);
  });
});

test('R2 a PR whose commit is here but not shown on main is not said to be unfetchable', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a'], log: [prOpened(7), 'event=run-finished phase=shipping'] });
  save(project, branchOf('B1'), 'a');
  // Squash-merged with other text: nothing of the branch is on main.
  fs.writeFileSync(path.join(project, 'rewritten.txt'), 'rewritten\n');
  gitAt(project, ['add', 'rewritten.txt']);
  gitAt(project, ['commit', '-q', '-m', 'Feature (#7)']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  lookupStandIn(project).merged(branchOf('B1'));
  await over(project, async (_rig, port) => {
    const said = words(await asking(port(), 'B1'));
    assert.match(said, /PR #7 was merged, but git cannot show that it went into main/);
    assert.doesNotMatch(said, /fetched/);
  });
});

// Story a was squash-merged with other text, so nothing of it is on main; the log names a PR.
function unseenWithLoggedPr(event: string, waits = true): string {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a'], log: [event, 'event=run-finished phase=shipping'] });
  save(project, branchOf('B1'), 'a');
  fs.writeFileSync(path.join(project, 'rewritten.txt'), 'rewritten\n');
  gitAt(project, ['add', 'rewritten.txt']);
  gitAt(project, ['commit', '-q', '-m', 'Feature (#7)']);
  if (waits) waiter(project, 'F2', 'Dark mode', ['B1']);
  return project;
}

const cannotLook = (pr: string): string =>
  `The app cannot look up pull requests in this project, so it cannot tell whether ${pr} is merged.`;

test('N1 with no way to look up PRs the question is asked, and its Yes frees what waits', async (t) => {
  const setups = [
    { name: 'no lookup script', setUp: () => undefined, event: prOpened(7), pr: 'PR #7' },
    { name: 'no code platform', setUp: (p: string) => branchPrs(p).none(), event: prOpened(7), pr: 'PR #7' },
    { name: 'no number in the log', setUp: () => undefined, event: 'event=pr-opened phase=shipping detail="opened"', pr: 'its PR' },
  ];
  for (const { name, setUp, event, pr: named } of setups) {
    await t.test(name, async () => {
      const project = unseenWithLoggedPr(event);
      setUp(project);
      await over(project, async (rig, port) => {
        await queue(rig, 'proj', 'F2');
        const card = await asking(port(), 'B1');
        assert.equal(card.need?.text, 'Is Feature B1 finished? The app cannot tell.');
        assert.equal(card.need?.body, cannotLook(named));
        assert.equal(runOf(rig, 'F2'), undefined, 'it waits for the answer');
        await sayYes(port(), 'B1');
        await built(rig, 'F2');
      });
    });
  }
});

test('N1 with nobody waiting it stays in its PR', async () => {
  const project = unseenWithLoggedPr(prOpened(7), false);
  await over(project, async (_rig, port) => {
    await cardWhen(port(), 'B1', 'B1 is in its PR', (c) => c.lane === 'inPr');
    const card = await askCard(port(), 'B1');
    assert.deepEqual([card.column, card.need], ['inPr', null]);
  });
});

test('N3 a stuck story is named once, and the others follow', async () => {
  const project = runProject('proj', {});
  for (const [fid, stories] of [['B1', ['B1-a', 'B1-b', 'B1-c']], ['B2', ['B2-a', 'B2-b']]] as const) {
    writeTask(project, fid, `Feature ${fid}`);
    feature(project, fid, { stories, says: { [`${fid}-b`]: 'stuck step=code' } });
    mergeCommit(project, save(project, branchOf(fid), `${fid}-a`));
    waiter(project, `F-${fid}`, `After ${fid}`, [fid]);
  }
  branchPrs(project);
  await over(project, async (_rig, port) => {
    assert.equal((await asking(port(), 'B1')).need?.body, 'Story B1-b is stuck. Nobody works on: Story B1-c.');
    assert.equal((await asking(port(), 'B2')).need?.body, 'Story B2-b is stuck.');
  });
});

const needEvents = (client: { readonly parser: { readonly frames: ReadonlyArray<{ readonly event?: string }> } }): number =>
  client.parser.frames.filter((f) => f.event === 'need').length;
const knowing = (id: string): string => `/api/events?known=${encodeURIComponent(id)}`;

test('K1 a restart gives no second notification for a question the app knows', async (t) => {
  const setups = {
    'no code platform': (p: ReturnType<typeof branchPrs>) => p.none(),
    'GitHub never answered': (p: ReturnType<typeof branchPrs>) => p.fail(true),
    'a kept answer': () => undefined,
  };
  for (const [name, setUp] of Object.entries(setups)) {
    await t.test(name, async () => {
      const project = runProject('proj', {});
      mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
      waiter(project, 'F2', 'Dark mode', ['B1']);
      const platform = branchPrs(project);
      setUp(platform);
      await over(project, async (_rig, port, again) => {
        const id = (await asking(port(), 'B1')).need?.ids[0] ?? '';
        // The new worker's first board comes while its lookup is still on.
        platform.slow(1);
        await again();
        const app = await openEvents(port(), knowing(id));
        try {
          assert.equal((await asking(port(), 'B1')).need?.ids[0], id, 'the same question');
          // Timing is the criterion: an announcement would be here by then.
          await new Promise((r) => setTimeout(r, 1500));
          assert.equal(needEvents(app), 0, name);
        } finally {
          app.close();
        }
      });
    });
  }
});

test('K1 a lookup that finds an open PR does close the id', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  const platform = branchPrs(project);
  platform.none();
  await over(project, async (_rig, port, again) => {
    const id = (await asking(port(), 'B1')).need?.ids[0] ?? '';
    branchPrs(project);
    platform.set(branchOf('B1'), [pr(9, 'open', tipOf(project, 'B1'))]);
    platform.slow(1);
    await again();
    const app = await openEvents(port(), knowing(id));
    try {
      await cardWhen(port(), 'B1', 'B1 is in its PR', (c) => c.lane === 'inPr');
      // The PR goes again, and a line of the log has it looked up once more.
      platform.set(branchOf('B1'), []);
      const log = path.join(path.dirname(stateFile(project, 'B1')), 'progress.log');
      fs.appendFileSync(log, `[harness] ts=${new Date().toISOString()} feature=B1 ${prOpened(9)}\n`);
      await waitFor(() => (needEvents(app) === 1 ? true : undefined), 15000, 'the question is announced again');
    } finally {
      app.close();
    }
  });
});

test('K2 a Yes given while GitHub cannot be asked still counts the skipped story', async () => {
  const project = skippedWithLoggedPr();
  const platform = branchPrs(project);
  platform.fail(true);
  await over(project, async (_rig, port, again) => {
    await sayYes(port(), 'B1');
    const said = /finished without 1 story$/;
    assert.match((await cardWhen(port(), 'B1', 'B1 is merged', merged)).status, said);
    platform.fail(false);
    await again();
    assert.match((await cardWhen(port(), 'B1', 'GitHub has answered', merged)).status, said);
  });
});

test('K3 a story marked stuck that is saved on main is not said to be stuck', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a', 'b'], says: { a: 'stuck step=code', b: 'stuck step=code' } });
  mergeCommit(project, save(project, branchOf('B1'), 'a'));
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  await over(project, async (_rig, port) => {
    assert.equal((await asking(port(), 'B1')).need?.body, 'Story b is stuck.');
  });
});

test('K4 a finished story taken out of the plan does not end the Yes', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a', 'b'] });
  for (const sid of ['a', 'b']) save(project, branchOf('B1'), sid);
  mergeCommit(project, branchOf('B1'));
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  await over(project, async (rig, port) => {
    await sayYes(port(), 'B1');
    feature(project, 'B1', { stories: ['a'] });
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
  });
});

test('K5 git that cannot read the commits is not said to be a missing base', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  const sha = save(project, branchOf('B1'), 'a');
  feature(project, 'B1', { stories: ['a'], commits: { a: sha } });
  mergeCommit(project, sha);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  branchPrs(project);
  // The first commit is gone from this throwaway repository, so `git log` fails while its branches are still listed.
  const first = gitAt(project, ['rev-list', '--max-parents=0', 'main']);
  fs.rmSync(path.join(project, '.git', 'objects', first.slice(0, 2), first.slice(2)), { force: true });
  await over(project, async (_rig, port) => {
    const said = words(await asking(port(), 'B1'));
    assert.match(said, /git could not read the commits of this project, so the app cannot tell whether the work is on main/);
    assert.doesNotMatch(said, /missing/);
  });
});

// Story a of `inMain` is on main and story b is stuck.
function stuckOne(inMain: boolean): string {
  const project = runProject('proj', {});
  writeTask(project, 'B1', 'Feature B1');
  feature(project, 'B1', { stories: ['a', 'b'], says: { b: 'stuck step=code' } });
  const sha = save(project, branchOf('B1'), 'a');
  if (inMain) mergeCommit(project, sha);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  return project;
}

test('K6 a stuck story gives no notification while the first lookup may replace it by the question', async (t) => {
  const setups = [
    { name: 'no code platform', setUp: (p: ReturnType<typeof branchPrs>) => p.none(), knows: true, told: 0 },
    { name: 'GitHub never answered', setUp: (p: ReturnType<typeof branchPrs>) => p.fail(true), knows: true, told: 0 },
    { name: 'a kept answer', setUp: () => undefined, knows: true, told: 0 },
    { name: 'an app that knows no id', setUp: (p: ReturnType<typeof branchPrs>) => p.none(), knows: false, told: 1 },
  ];
  for (const { name, setUp, knows, told } of setups) {
    await t.test(name, async () => {
      const project = stuckOne(true);
      const platform = branchPrs(project);
      setUp(platform);
      await over(project, async (_rig, port, again) => {
        const id = (await asking(port(), 'B1')).need?.ids[0] ?? '';
        platform.slow(1);
        await again();
        const app = await openEvents(port(), knowing(knows ? id : ''));
        try {
          await asking(port(), 'B1');
          // Timing is the criterion: an announcement would be here by then.
          await new Promise((r) => setTimeout(r, 1500));
          assert.equal(needEvents(app), told, name);
        } finally {
          app.close();
        }
      });
    });
  }
});

test('K6 a stuck Feature with nothing on main is told at once', async () => {
  const project = stuckOne(false);
  const platform = branchPrs(project);
  platform.slow(4);
  await over(project, async (_rig, port) => {
    const app = await openEvents(port(), knowing(''));
    try {
      await waitFor(() => (needEvents(app) === 1 ? true : undefined), 3000, 'told while the lookup is still on');
    } finally {
      app.close();
    }
  });
});
