// A story added after a Feature's PR was merged (story 6jG5GQg448pJxmJ2: AC1, AC2, AC8). Stories are added and
// approved by the project's own feature-state.js; `claude` and the code platform are stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { recentActivity } from '../lib/activity.js';
import { loadFeature } from '../lib/board-files.js';
import { prLinesOf } from '../lib/proof.js';
import { currentLog } from '../lib/readers/progress-log.js';
import { cleanup, request } from './helpers.js';
import { accepted, featureState, gone, logLine, newRun, pids, textOf, until, writeText } from './control-helpers.js';
import { answer, asking, cardWhen, sayYes, waiter } from './finished-helpers.js';
import { atGate, BUSY, conflict, detailOf, gate, nextRuns, question, slotsBecome, slotsOf, stateOf, taken } from './gate-helpers.js';
import { branchOf, branchPrs, feature, mergeCommit, pr, save, squash, stateFile } from './proof-helpers.js';
import { board, built, cardOf, eventually, finish, finishingScript, queue, queueFile, queueItems, runOf } from './queue-helpers.js';
import { runProject, saveFirstRun, startRig, writeFeature, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { isAlive } from './stub.js';
import type { StubRun } from './stub.js';
import { turnEndingWith } from './turn-helpers.js';

const FIVE = ['one-1', 'one-2', 'one-3', 'one-4', 'one-5'];
const SIXTH = 'one-6';
const WORDS = 'Mail an order to its buyer';

const reasonOf = async (port: number, fid: string): Promise<string> =>
  String((await queueItems(port)).find((i) => i.fid === fid)?.reason);
const laneOf = async (port: number, fid: string): Promise<string> =>
  ((await cardOf(port, 'proj', fid)) as unknown as { lane: string }).lane;

// The worker's earlier run of the Feature, which gave its slot back when its first PR was open.
function firstRun(rig: Rig, fid: string): void {
  saveFirstRun(rig.home, { project: 'proj', fid, run: '00000000-0000-4000-8000-000000000001', pid: 2 ** 30, state: 'ended', freed: true });
}

// `/implement <fid> --add` in a terminal, as far as the files go: the story added, its gate not yet shown.
function addStory(project: string, fid: string, sid: string, stories: readonly string[]): void {
  const dir = path.join(project, 'tasks', 'features', fid);
  writeText(project, fid, 'stories.json', JSON.stringify(stories.map((id) => ({ id, title: `Story ${id}`, state: 'OPEN', blockers: [] }))));
  const draft = path.join(dir, 'added-1.md');
  fs.writeFileSync(draft, [
    `## Story #${sid} — Mail an order`, '', '**Modules touched:** billing', '**Interface changes:** none', '**New dependencies:** none',
    '**Never-breaks at risk:** none', '', '**Points:** 3 (one file and its test)', '',
    '**Acceptance criteria and their proofs:**', `1. [W.1] ${WORDS}`, '   - Proof: unit — a test', '',
  ].join('\n'));
  featureState(project, ['add-story', '--feature', fid, '--story', sid, '--plan-file', draft, '--wanted', WORDS]);
}

const showGate = (project: string, fid: string): string => featureState(project, ['set', '--feature', fid, 'gate-shown=yes']);

// The rows of the first PR's stories say so, as /implement marks them.
function markMerged(project: string, fid: string, stories: readonly string[]): void {
  for (const sid of stories) featureState(project, ['set', '--feature', fid, '--story', sid, 'merged=7']);
}

// F1 with five stories merged in PR #7 and, in its log, that PR and the finish after it.
function mergedByPr(project: string): { readonly shas: readonly string[]; readonly prs: ReturnType<typeof branchPrs> } {
  writeTask(project, 'F1', 'Feature 1');
  const shas = FIVE.map((sid) => save(project, branchOf('F1'), sid));
  mergeCommit(project, shas[4] as string);
  feature(project, 'F1', {
    stories: FIVE,
    commits: Object.fromEntries(FIVE.map((sid, i) => [sid, shas[i] as string])),
    log: ['event=run-started phase=coding detail="x"', 'event=pr-opened phase=shipping detail="PR #7"', 'event=run-finished phase=shipping detail="x"'],
  });
  const state = stateFile(project, 'F1');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('title: Feature F1', 'title: Feature 1'));
  markMerged(project, 'F1', FIVE);
  const prs = branchPrs(project);
  prs.set(branchOf('F1'), [pr(7, 'merged', shas[4] as string)]);
  return { shas, prs };
}

const running = (sid: string) => ({ state: ['set', '--feature', '$FID', '--story', sid, 'status=running', 'step=code'] });

// Waits until the worker has taken in the end of the turn: its card waits, or its program has been ended.
async function afterTheTurn(rig: Rig, run: StubRun): Promise<void> {
  rig.stub.signal('turn-F1');
  await eventually(
    async () => ((await cardOf(rig.worker.port, 'proj', 'F1')).status === 'Waiting on you' || !isAlive(run.pid) ? true : undefined),
    'the worker has seen the turn end',
  );
}

// The build of the story `sid`, of a Feature whose log already holds the first PR and its finish: it keeps its slot and
// its program, pauses and resumes, and is over once PR #8 is open. `head`: the branch's commit the PRs name.
async function endsOnlyWithItsOwnPr(project: string, prs: ReturnType<typeof branchPrs>, sid: string, head: string): Promise<void> {
  const rig = await startRig({ stub: { script: [...BUSY, running(sid), { gate: 'turn-$FID' }, ...turnEndingWith('Waiting for the helpers.')] }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    firstRun(rig, 'F1');
    await queue(rig, 'proj', 'F1');
    const run = await newRun(rig, 'F1');
    await slotsBecome(port, 1, 1);

    await afterTheTurn(rig, run);
    assert.ok(isAlive(run.pid), 'the old pr-opened and run-finished lines end nothing');
    assert.equal(rig.stub.inputClosed(run.pid), false, 'its input is still open');
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 1 });

    await accepted(port, 'F1', 'pause');
    featureState(project, ['set', '--feature', 'F1', '--story', sid, 'step=review']);
    await until(port, 'F1', 'paused');
    await gone(run.pid);
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 1 }, 'the paused build keeps its slot');

    nextRuns(rig.stub, {
      script: [...BUSY, { gate: 'pr-$FID' }, ...turnEndingWith('The PR is open.')],
    });
    const before = pids(rig);
    await accepted(port, 'F1', 'resume');
    const again = await newRun(rig, 'F1', before);
    assert.ok(isAlive(again.pid));
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 1 });

    // The new PR, open and in the log: now the build is over.
    prs.set(branchOf('F1'), [pr(8, 'open', head), pr(7, 'merged', head)]);
    logLine(project, 'F1', 'pr-opened', 'PR #8');
    rig.stub.signal('pr-F1');
    await gone(again.pid);
    await slotsBecome(port, 0, 1);
  } finally {
    await rig.dispose();
  }
}

test('AC8 an old pull request does not end the new build', async () => {
  const project = runProject('proj', {});
  const { shas, prs } = mergedByPr(project);
  addStory(project, 'F1', SIXTH, FIVE);
  showGate(project, 'F1');
  featureState(project, ['approve', '--feature', 'F1']);
  await endsOnlyWithItsOwnPr(project, prs, SIXTH, shas[4] as string);
});

test('AC8 AC5 the build of the stories left over is not ended by the first pull request', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'F1', 'Feature 1');
  const shas = FIVE.slice(0, 3).map((sid) => save(project, branchOf('F1'), sid));
  const head = shas[2] as string;
  mergeCommit(project, head);
  feature(project, 'F1', {
    stories: FIVE,
    commits: Object.fromEntries(shas.map((sha, i) => [FIVE[i] as string, sha])),
    log: ['event=run-started phase=coding detail="x"', 'event=pr-opened phase=shipping detail="PR #7"', 'event=run-finished phase=shipping detail="x"'],
  });
  markMerged(project, 'F1', FIVE.slice(0, 3));
  assert.doesNotMatch(textOf(project, 'F1', 'progress.log'), /story-added/);
  const prs = branchPrs(project);
  prs.set(branchOf('F1'), [pr(7, 'merged', head)]);
  await endsOnlyWithItsOwnPr(project, prs, FIVE[3] as string, head);
});

for (const left of ['stuck', 'skipped']) {
  test(`AC8 a first pull request opened with a story ${left} still ends the build`, async () => {
    const project = runProject('proj', {});
    writeTask(project, 'F1', 'Feature 1');
    feature(project, 'F1', { stories: ['one-1', 'one-2'] });
    branchPrs(project);
    const script = [
      ...BUSY, { state: ['set', '--feature', '$FID', '--story', 'one-1', 'status=committed', 'commit=abc1234'] },
      { state: ['set', '--feature', '$FID', '--story', 'one-2', `status=${left}`] },
      { gate: 'turn-$FID' }, ...turnEndingWith('The PR is open.'),
    ];
    const rig = await startRig({ stub: { script }, settings: { slots: 1 }, projects: { proj: project } });
    try {
      await queue(rig, 'proj', 'F1');
      const run = await newRun(rig, 'F1');
      await slotsBecome(rig.worker.port, 1, 1);
      await eventually(() => (textOf(project, 'F1', 'feature-state.md').includes(`status=${left}`) ? true : undefined), `one-2 is ${left}`);
      logLine(project, 'F1', 'pr-opened', 'PR #7');
      rig.stub.signal('turn-F1');
      await gone(run.pid);
      await slotsBecome(rig.worker.port, 0, 1);
    } finally {
      await rig.dispose();
    }
  });
}

// ── A dropped added story ────────────────────────────────────────────

// What the board and the slots say of F1.
async function readingOf(port: number): Promise<unknown> {
  const card = (await cardOf(port, 'proj', 'F1')) as unknown as { column: string; lane: string; need: { kind: string } | null };
  return { column: card.column, lane: card.lane, need: card.need?.kind ?? null, slots: await slotsOf(port) };
}

// The stand-in for the tracker's close-issue.sh, which dropping a story calls.
function dropStory(project: string, sid: string): void {
  const dir = path.join(project, '.claude', 'trackers', 'active');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'close-issue.sh'), '#!/bin/bash\n', { mode: 0o755 });
  featureState(project, ['drop-added', '--feature', 'F1', '--story', sid, '--tracker-dir', dir]);
}

// Reads F1 on a new worker, so that nothing is remembered from before, with the ended run of its first build saved.
async function readAfresh(project: string): Promise<unknown> {
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    saveFirstRun(rig.home, { project: 'proj', fid: 'F1', run: '00000000-0000-4000-8000-000000000001', pid: 2 ** 30, state: 'ended' });
    const read = await readingOf(rig.worker.port);
    assert.deepEqual(rig.stub.runs(), []);
    return read;
  } finally {
    // The projects stay for the next reading.
    await rig.worker.stop();
    rig.stub.dispose();
    cleanup(path.dirname(rig.home), rig.userHome);
  }
}

test('AC8 a dropped added story leaves a merged Feature reading as before', async () => {
  const project = runProject('proj', {});
  mergedByPr(project);
  // Here git cannot tell and the platform cannot be asked, so only the Feature's own files say the build is over.
  const unproven = runProject('other', {});
  writeTask(unproven, 'F1', 'Feature 1');
  const shas = FIVE.map((sid) => save(unproven, branchOf('F1'), sid));
  squash(unproven, branchOf('F1'));
  feature(unproven, 'F1', {
    stories: FIVE,
    commits: Object.fromEntries(FIVE.map((sid, i) => [sid, shas[i] as string])),
    log: ['event=pr-opened phase=shipping detail="PR #7"', 'event=run-finished phase=shipping detail="x"'],
  });
  markMerged(unproven, 'F1', FIVE);
  branchPrs(unproven).fail(true);
  try {
    const [merged, blind] = [await readAfresh(project), await readAfresh(unproven)];
    assert.deepEqual(merged, { column: 'merged', lane: 'merged', need: null, slots: { inUse: 0, total: 5 } });
    assert.deepEqual((blind as { slots: unknown }).slots, { inUse: 0, total: 5 });

    for (const folder of [project, unproven]) {
      addStory(folder, 'F1', SIXTH, FIVE);
      showGate(folder, 'F1');
      dropStory(folder, SIXTH);
      assert.match(textOf(folder, 'F1', 'progress.log'), / event=story-added /, 'the log still says a story was added');
      assert.doesNotMatch(textOf(folder, 'F1', 'feature-state.md'), new RegExp(`^story ${SIXTH}:`, 'm'));
    }
    assert.deepEqual(await readAfresh(project), merged);
    assert.deepEqual(await readAfresh(unproven), blind);
  } finally {
    cleanup(path.dirname(project), path.dirname(unproven));
  }
});

// A whole look at Up next: a Feature queued behind the one that waits is started, so the round has passed it.
async function fullLook(rig: Rig, marker: string): Promise<void> {
  await queue(rig, 'proj', marker);
  await built(rig, marker);
  finish(rig, marker);
}

async function stillWaits(rig: Rig, marker: string, when: string): Promise<void> {
  await fullLook(rig, marker);
  assert.equal(runOf(rig, 'F2'), undefined, `${when}: Feature 2 has not started`);
  assert.match(await reasonOf(rig.worker.port, 'F2'), /^Starts after Feature 1 is /, when);
}

test('AC2 Feature 2 waits for the second pull request and for the Yes', async () => {
  const project = runProject('proj', {});
  const { shas, prs } = mergedByPr(project);
  waiter(project, 'F2', 'Dark mode', ['F1']);
  for (const marker of ['M1', 'M2', 'M3', 'M4', 'M5']) writeFeature(project, marker);
  const rig = await startRig({ stub: { script: finishingScript() }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const { port } = rig.worker;
    firstRun(rig, 'F1');
    await queue(rig, 'proj', 'F2');
    await answer(port, 'F1', 'more');

    addStory(project, 'F1', SIXTH, FIVE);
    await stillWaits(rig, 'M1', 'the story is being written');
    assert.ok(!['merged', 'completed'].includes(await laneOf(port, 'F1')), 'with a story to build it is not Merged');

    showGate(project, 'F1');
    await stillWaits(rig, 'M2', 'the story is at its gate');
    assert.ok(!['merged', 'completed'].includes(await laneOf(port, 'F1')));

    nextRuns(rig.stub, {
      script: [
        ...BUSY, running(SIXTH), { gate: 'turn-$FID' }, ...turnEndingWith('Waiting for the helpers.'),
        { gate: 'pr-$FID' }, ...turnEndingWith('The PR is open.'),
      ],
    });
    await taken(port, 'F1', 'approve');
    const run = await newRun(rig, 'F1');
    nextRuns(rig.stub, { script: finishingScript() });
    await afterTheTurn(rig, run);
    assert.ok(isAlive(run.pid), 'the build is not ended by the first pull request');
    assert.equal(rig.stub.inputClosed(run.pid), false, 'the build is not ended by the first pull request');
    await stillWaits(rig, 'M3', 'the story is being built');
    assert.equal(await laneOf(port, 'F1'), 'running');

    const sixth = save(project, branchOf('F1'), SIXTH);
    featureState(project, ['set', '--feature', 'F1', '--story', SIXTH, 'status=committed', `commit=${sixth}`]);
    prs.set(branchOf('F1'), [pr(8, 'open', sixth), pr(7, 'merged', shas[4] as string)]);
    // Written now, as progress.js writes it, so that the code platform is asked again.
    logLine(project, 'F1', 'pr-opened', 'PR #8');
    rig.stub.signal('pr-F1');
    await gone(run.pid);
    await cardWhen(port, 'F1', 'Feature 1 is In PR', (card) => card.lane === 'inPr');
    await stillWaits(rig, 'M4', 'the second pull request is open');

    mergeCommit(project, sixth);
    prs.set(branchOf('F1'), [pr(8, 'merged', sixth), pr(7, 'merged', shas[4] as string)]);
    // A new worker on the same home asks the code platform afresh, without waiting out the kept answer.
    await rig.worker.stop();
    next = await rig.again();
    const { port: newPort } = next;
    const after: Rig = { ...rig, worker: next, start: (p, fid) => request(newPort, 'POST', `/api/features/${p}/${fid}/start`) };
    const again = await asking(newPort, 'F1');
    assert.equal(again.lane, 'merged');
    await stillWaits(after, 'M5', 'merged, and not yet said to be finished');

    await sayYes(newPort, 'F1');
    await built(rig, 'F2');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC2 a Yes given before the story was added no longer counts', async () => {
  const project = runProject('proj', {});
  const { shas, prs } = mergedByPr(project);
  waiter(project, 'F2', 'Dark mode', ['F1']);
  writeFeature(project, 'M1');
  writeFeature(project, 'M2');
  const rig = await startRig({ stub: { script: finishingScript() }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const { port } = rig.worker;
    await sayYes(port, 'F1');
    addStory(project, 'F1', SIXTH, FIVE);
    await queue(rig, 'proj', 'F2');
    await stillWaits(rig, 'M1', 'a story was added after the Yes');

    const sixth = save(project, branchOf('F1'), SIXTH);
    featureState(project, ['set', '--feature', 'F1', '--story', SIXTH, 'status=committed', `commit=${sixth}`]);
    mergeCommit(project, sixth);
    prs.set(branchOf('F1'), [pr(8, 'merged', sixth), pr(7, 'merged', shas[4] as string)]);
    await rig.worker.stop();
    next = await rig.again();
    const { port: newPort } = next;
    const after: Rig = { ...rig, worker: next, start: (p, fid) => request(newPort, 'POST', `/api/features/${p}/${fid}/start`) };
    await asking(newPort, 'F1');
    await stillWaits(after, 'M2', 'its second pull request is merged');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

// ── Approving a merged Feature ───────────────────────────────────────

test('AC8 approving a merged Feature with nothing left to build starts nothing', async () => {
  const project = runProject('proj', {});
  mergedByPr(project);
  const state = stateFile(project, 'F1');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('plan-approved: yes', 'plan-approved: no'));
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    firstRun(rig, 'F1');
    const asked = await cardWhen(port, 'F1', 'F1 is at its gate', (card) => card.need?.kind === 'planGate');
    assert.deepEqual([asked.column, asked.lane], ['needsYou', 'merged']);

    await taken(port, 'F1', 'approve');
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m, 'the approval is saved');
    await eventually(() => (queueFile(rig.home).includes('"F1"') ? undefined : true), 'F1 is dropped from Up next');
    // A run is saved before its program starts, so an unchanged one means none was started.
    const runs = JSON.parse(fs.readFileSync(path.join(rig.home, 'runs.json'), 'utf8')) as { runs: { pid: number }[] };
    assert.deepEqual(runs.runs.map((r) => r.pid), [2 ** 30], 'no claude process is started');
    assert.deepEqual(rig.stub.runs(), []);
    await cardWhen(port, 'F1', 'the card is back in Merged', (card) => card.column === 'merged' && card.need === null);
    assert.equal((await board(port)).cards.find((c) => c.fid === 'F1')?.position ?? null, null);
  } finally {
    await rig.dispose();
  }
});

test('AC8 approving a merged Feature with an added story ahead starts its build', async () => {
  const project = runProject('proj', {});
  mergedByPr(project);
  addStory(project, 'F1', SIXTH, FIVE);
  showGate(project, 'F1');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    firstRun(rig, 'F1');
    await taken(rig.worker.port, 'F1', 'approve');
    await built(rig, 'F1');
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
  } finally {
    await rig.dispose();
  }
});

// ── An added story beside an older typed answer ──────────────────────

// The answer as `questions.js list` prints it, which is how the plan's section records it.
const TYPED = 'keep the "old" rows';
const WORKED = '- q1: "keep the \\"old\\" rows"';

// F1 planned, its typed answer saved, and the plan approved in a terminal; `worked` is the plan's line about it.
function approvedWithTypedAnswer(project: string, worked: string | null): void {
  atGate(project, 'F1', [question('q1', 'Which table name?')]);
  const script = path.join(project, '.claude', 'skills', 'implement', 'bin', 'questions.js');
  execFileSync(process.execPath, [script, 'answer', '--question', 'q1', '--custom', TYPED, '--feature', 'F1', '--root', project]);
  if (worked !== null) {
    writeText(project, 'F1', 'plan.md', `${textOf(project, 'F1', 'plan.md')}\n## Answers worked into the plan\n\n${worked}\n`);
  }
  featureState(project, ['approve', '--feature', 'F1']);
}

test('AC1 an added story can be approved from the app after an older typed answer', async () => {
  const project = runProject('proj', {});
  approvedWithTypedAnswer(project, WORKED);
  addStory(project, 'F1', 'S2', ['S1']);
  showGate(project, 'F1');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    assert.deepEqual((await detailOf(port, 'F1')).gate, gate(true, false, [], false, true));
    await taken(port, 'F1', 'approve');
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
  } finally {
    await rig.dispose();
  }
});

for (const [name, worked] of [['no line in the plan', null], ['only an older text in the plan', '- q1: "drop the old rows"']] as const) {
  test(`AC1 a typed answer with ${name} still blocks the approval of an added story`, async () => {
    const project = runProject('proj', {});
    approvedWithTypedAnswer(project, worked);
    addStory(project, 'F1', 'S2', ['S1']);
    showGate(project, 'F1');
    const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
    try {
      const { port } = rig.worker;
      assert.deepEqual((await detailOf(port, 'F1')).gate, gate(true, false, [], true, false));
      await conflict(port, 'F1', 'approve', /q1|typed|plan/i);
      assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m);
    } finally {
      await rig.dispose();
    }
  });
}

// ── The rule for "this build is over" ────────────────────────────────

type Row = readonly [sid: string, status: string, merged?: string];

// The same rows and log, and the same answer, as the skill's cases (skills/implement/__tests__/second-pr.test.js).
const OVER_CASES: readonly (readonly [string, readonly Row[], readonly string[], readonly string[]])[] = [
  ['an added story that was skipped cancels nothing', [['901', 'committed', '7'], ['902', 'skipped']],
    ['pr-opened PR #7', 'run-finished x', 'story-added:902 x'], ['pr-opened', 'run-finished']],
  ['a skipped added story beside one still to build', [['901', 'committed', '7'], ['902', 'skipped'], ['903', 'pending']],
    ['pr-opened PR #7', 'story-added:903 x', 'story-added:902 x'], []],
  ['a PR written without the # is read, so an earlier one is known', [['901', 'committed', '97'], ['902', 'pending']],
    ['pr-opened PR 97', 'run-finished x'], []],
  ['a later one written without the # ends it', [['901', 'committed', '97'], ['902', 'pending']],
    ['pr-opened PR 97', 'pr-opened PR 98'], ['pr-opened']],
];

const lineOf = (entry: string) => {
  const [head = '', ...detail] = entry.split(' ');
  const [event = '', story = '-'] = head.split(':');
  return { ts: '2026-12-01T12:00:00Z', feature: '1', story, event, phase: 'shipping', detail: detail.join(' ') };
};

for (const [name, rows, log, left] of OVER_CASES) {
  test(`AC8 the rule: ${name}`, () => {
    const stories = rows.map(([sid, status, merged]) => ({ sid, status, ...(merged === undefined ? {} : { merged }) }));
    const kept = currentLog({ log: log.map(lineOf), state: { stories: stories as never } });
    assert.deepEqual(kept.map((l) => l.event).filter((e) => e !== 'story-added'), left);
  });
}

test('AC8 a pull request logged again after a later push is not a new one', () => {
  const project = runProject('proj', {});
  feature(project, 'F1', {
    stories: FIVE,
    log: ['event=pr-opened phase=shipping detail="PR #7"', 'event=story-added phase=planning detail="x"',
      'event=pr-opened phase=shipping detail="PR 7"', 'event=pr-opened phase=shipping detail="PR #8"'],
  });
  try {
    const facts = loadFeature(project, 'proj', 'F1').value;
    assert.ok(facts);
    assert.deepEqual(prLinesOf(facts).map((l) => l.detail), ['PR 7', 'PR #8'], 'one for each PR, the newest of each');
    const told = recentActivity([{ id: 'proj', path: project }]).filter((e) => e.kind === 'pr');
    assert.equal(told.length, 2, 'the activity list says each PR was opened once');
  } finally {
    cleanup(path.dirname(project));
  }
});

test('AC8 AC5 the build of the stories left over keeps its slot before the merged rows are marked', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'F1', 'Feature 1');
  const shas = FIVE.slice(0, 3).map((sid) => save(project, branchOf('F1'), sid));
  mergeCommit(project, shas[2] as string);
  feature(project, 'F1', {
    stories: FIVE,
    commits: Object.fromEntries(shas.map((sha, i) => [FIVE[i] as string, sha])),
    log: ['event=run-started phase=coding detail="x"', 'event=pr-opened phase=shipping detail="PR #7"', 'event=run-finished phase=shipping detail="x"'],
  });
  branchPrs(project).set(branchOf('F1'), [pr(7, 'merged', shas[2] as string)]);
  const script = [...BUSY, running(FIVE[3] as string), { gate: 'turn-$FID' }, ...turnEndingWith('Waiting for the helpers.')];
  const rig = await startRig({ stub: { script }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    firstRun(rig, 'F1');
    await queue(rig, 'proj', 'F1');
    const run = await newRun(rig, 'F1');
    assert.doesNotMatch(textOf(project, 'F1', 'feature-state.md'), /merged=/);
    await slotsBecome(rig.worker.port, 1, 1);
    assert.ok(isAlive(run.pid));
  } finally {
    await rig.dispose();
  }
});
