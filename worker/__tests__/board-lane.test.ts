// The line under each card's title and its lane. The words are DESIGN.md §4.1's and the prototype's, written by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import {
  COMMITTED, MINUTE, T0, addFeature, addIssue, at, atStep, cardOf, columnOf, emptyProject, question,
} from './board-world.js';
import { cleanup, gitFixtureProject, ownFolder, postJson, request, spawnWorker, tempHome, tempRepoWithBranch } from './helpers.js';
import type { Story } from './board-world.js';

const NOW = new Date(T0 + 5 * MINUTE);
const none: ReadonlySet<string> = new Set();
const boardOf = (project: string, now = NOW): Promise<Board> =>
  buildBoard([{ id: 'proj', path: project }], { now, workerRuns: none });

test("every state has the design's line and its lane (AC3)", async () => {
  const project = emptyProject('proj');
  try {
    addFeature(project, 'writing', { approved: false, gateShown: false });
    addFeature(project, 'gate', { approved: false, questions: [question('q1', 'Which?')] });
    addFeature(project, 'ready', {});
    addFeature(project, 'interface', { stories: atStep('interface') });
    addFeature(project, 'tests', { stories: atStep('tests') });
    addFeature(project, 'red', { stories: atStep('red') });
    addFeature(project, 'code', { stories: atStep('code') });
    addFeature(project, 'green', { stories: atStep('green') });
    addFeature(project, 'review', { stories: atStep('review') });
    addFeature(project, 'commit', { stories: atStep('commit') });
    addFeature(project, 'quiet', { stories: atStep('code'), ts: T0 - 37 * MINUTE });
    addFeature(project, 'asks', { stories: atStep('code'), questions: [question('q1', 'Which?')] });
    addFeature(project, 'stuck', {
      stories: [{ sid: 's10', status: 'committed' }, { sid: 's20', status: 'stuck', step: 'tests' }, { sid: 's30', status: 'held' }],
    });
    addFeature(project, 'panel', { stories: COMMITTED, phase: 'reviewing', checks: ['security', 'architecture', 'acceptance'] });
    addFeature(project, 'proving', { stories: COMMITTED, phase: 'testing', checks: ['security', 'architecture', 'acceptance'] });
    addFeature(project, 'unknown', { stories: atStep('polishing') });
    addFeature(project, 'between', { stories: [{ sid: 's10', status: 'committed' }, { sid: 's20', status: 'pending' }] });
    addFeature(project, 'shipping', { stories: COMMITTED, phase: 'shipping' });
    addIssue(project, 'waits', 'Waiting feature', ['code']);
    // A check that failed did not report.
    fs.appendFileSync(path.join(project, 'tasks', 'features', 'panel', 'review', 'status.log'),
      'check=tests findings=0 result=failed updated=2026-12-10T10:00:00Z\n');

    const board = await boardOf(project);
    // [fid, line, lane, column]
    const expected: readonly (readonly [string, string, string, string])[] = [
      ['writing', 'Writing its plan · plan gate next', 'upNext', 'upNext'],
      ['gate', 'Plan ready · 1 question open', 'upNext', 'needsYou'],
      ['ready', 'Approved · not in Up next', 'upNext', 'upNext'],
      ['waits', 'Starts after Feature code is merged', 'upNext', 'upNext'],
      ['interface', 'Story 2 · writing the interface', 'running', 'running'],
      ['tests', 'Story 2 · writing tests', 'running', 'running'],
      ['red', 'Story 2 · showing red', 'running', 'running'],
      ['code', 'Story 2 · writing code', 'running', 'running'],
      ['green', 'Story 2 · showing green', 'running', 'running'],
      ['review', 'Story 2 · two reviews', 'running', 'running'],
      ['commit', 'Story 2 · committing', 'running', 'running'],
      ['quiet', 'No new step for 42 min', 'running', 'running'],
      ['panel', 'Review panel · 3 checks done', 'running', 'running'],
      ['proving', 'Prove it', 'running', 'running'],
      ['unknown', 'Story 2 · building', 'running', 'running'],
      ['between', 'Between stories', 'running', 'running'],
      ['shipping', 'Opening the PR', 'running', 'running'],
    ];
    const shown = expected.map(([fid]) => [fid, cardOf(board, fid).line, cardOf(board, fid).lane, columnOf(board, fid)]);
    assert.deepEqual(shown, expected);

    for (const [fid, words] of [['asks', 'Question on story 2'], ['stuck', 'Stuck on story 2']] as const) {
      assert.equal(cardOf(board, fid).line, words, `${fid}: no line of progress.log to take more from`);
      assert.equal(cardOf(board, fid).lane, 'running', fid);
      assert.equal(columnOf(board, fid), 'needsYou', fid);
    }

    assert.deepEqual(cardOf(board, 'waits').waitsOn, { project: 'proj', fid: 'code', title: 'Feature code' });
    for (const fid of ['ready', 'code', 'gate']) assert.equal(cardOf(board, fid).waitsOn, null, `${fid} waits on nothing`);
    assert.deepEqual(board.warnings, []);
  } finally {
    cleanup(path.dirname(project));
  }
});

// A line of progress.log written `minutes` after T0; the board is read five minutes after T0.
const paused = (minutes: number, story: string, detail: string): string =>
  `ts=${at(T0 + minutes * MINUTE)} ${story}event=run-paused phase=coding detail="${detail}"`;

test("a question's line says which story and how long ago it was asked (AC3)", async () => {
  const project = emptyProject('proj');
  const asked = [question('pause-1', 'Answered?', 'home'), question('pause-2', 'Which?')];
  try {
    addFeature(project, 'story', {
      stories: atStep('code'), questions: asked,
      log: [paused(-120, 'story=s20 ', 'pause-1: an earlier question'), paused(1, 'story=s20 ', 'pause-2: which way')],
    });
    addFeature(project, 'whole', {
      stories: COMMITTED, phase: 'reviewing', questions: asked, log: [paused(1, '', 'pause-2: which way')],
    });
    addFeature(project, 'unlogged', { stories: COMMITTED, phase: 'reviewing', questions: asked });
    const board = await boardOf(project);
    assert.equal(cardOf(board, 'story').line, 'Question on story 2 · 4 min ago');
    assert.equal(cardOf(board, 'whole').line, 'Question · 4 min ago', 'no story to name');
    assert.equal(cardOf(board, 'unlogged').line, 'Question');
    for (const fid of ['story', 'whole', 'unlogged']) {
      assert.deepEqual([cardOf(board, fid).lane, columnOf(board, fid)], ['running', 'needsYou'], fid);
    }
  } finally {
    cleanup(path.dirname(project));
  }
});

// Times are counted from NOW, five minutes after T0.
const before = (minutes: number): number => NOW.getTime() - minutes * MINUTE;
const HOUR = 60;
const DAY = 24 * HOUR;

test('a long quiet run says hours, then days, and a time ahead of the clock is no quiet run (AC3, AC8)', async () => {
  const project = emptyProject('proj');
  try {
    for (const [fid, minutes] of [
      ['under', 59], ['hour', HOUR], ['hours', 5 * HOUR + 20], ['day', DAY], ['days', 13 * DAY + 600], ['ahead', -90],
    ] as const) addFeature(project, fid, { stories: atStep('code'), ts: before(minutes) });
    const board = await boardOf(project);
    const shown = ['under', 'hour', 'hours', 'day', 'days', 'ahead'].map((fid) => cardOf(board, fid).line);
    assert.deepEqual(shown, [
      'No new step for 59 min', 'No new step for 1 h', 'No new step for 5 h', 'No new step for 1 d',
      'No new step for 13 d', 'Story 2 · writing code',
    ]);
    assert.equal(cardOf(board, 'days').status, 'No new step for 13 d');
  } finally {
    cleanup(path.dirname(project));
  }
});

test("a question's age takes the same steps, and under a minute or ahead of the clock it is just now (AC3)", async () => {
  const project = emptyProject('proj');
  try {
    const ages = [['now', 0.5], ['ahead', -90], ['minute', 1], ['hours', 5 * HOUR], ['days', 13 * DAY]] as const;
    for (const [fid, minutes] of ages) {
      addFeature(project, fid, {
        stories: atStep('code'), questions: [question('pause-1', 'Which?')],
        log: [paused(5 - minutes, 'story=s20 ', 'pause-1: which way')],
      });
    }
    const board = await boardOf(project);
    assert.deepEqual(ages.map(([fid]) => cardOf(board, fid).line), [
      'Question on story 2 · just now', 'Question on story 2 · just now', 'Question on story 2 · 1 min ago',
      'Question on story 2 · 5 h ago', 'Question on story 2 · 13 d ago',
    ]);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a feature merged under a minute ago, or ahead of the clock, is merged just now (AC3)', async () => {
  const merged = gitFixtureProject('merged-today', true);
  try {
    for (const [minutes, line] of [
      [0.5, 'Merged just now'], [-10, 'Merged just now'], [1, 'Merged 1 min ago'], [13 * DAY, 'Merged 13 d ago'],
    ] as const) {
      const card = cardOf(await boardOf(merged.folder, new Date(T0 + minutes * MINUTE)), 'fdone');
      assert.deepEqual([card.line, card.status], [line, line], `${minutes} min after the merge`);
    }
  } finally {
    cleanup(path.dirname(merged.folder));
  }
});

test("a stuck story's line carries the same cause as its card (AC3, AC5)", async () => {
  const project = emptyProject('proj');
  const stuck = (reason?: string): readonly Story[] => [
    { sid: 's10', status: 'committed' }, { sid: 's20', status: 'stuck', ...(reason === undefined ? {} : { reason }) },
  ];
  const earlier = 'story=s20 event=step phase=coding detail="green: 84/84"';
  const told = 'story=s20 event=story-stuck phase=coding detail="SAMPLE_KEY is missing from .env.test"';
  const other = 'story=s10 event=step phase=coding detail="about another story"';
  try {
    addFeature(project, 'both', { stories: stuck('the sample database is down'), log: [earlier, told] });
    addFeature(project, 'cause', { stories: stuck(), log: [earlier, told, other] });
    addFeature(project, 'earlier', { stories: stuck(), log: [earlier, 'story=s20 event=story-stuck phase=coding'] });
    addFeature(project, 'silent', { stories: stuck(), log: ['story=s20 event=story-stuck phase=coding'] });
    // What `stuck` records without --reason is no reason.
    addFeature(project, 'unsaid', { stories: stuck('no reason given'), log: [earlier, told] });
    addFeature(project, 'unsaid-silent', { stories: stuck('no reason given'), log: [earlier] });
    const board = await boardOf(project);
    const shown = ['both', 'cause', 'earlier', 'silent', 'unsaid', 'unsaid-silent'].map((fid) => [cardOf(board, fid).line, cardOf(board, fid).need?.body]);
    assert.deepEqual(shown, [
      ['Stuck on story 2 · the sample database is down', 'the sample database is down'],
      ['Stuck on story 2 · SAMPLE_KEY is missing from .env.test', 'SAMPLE_KEY is missing from .env.test'],
      ['Stuck on story 2', 'Stuck'],
      ['Stuck on story 2', 'Stuck'],
      ['Stuck on story 2 · SAMPLE_KEY is missing from .env.test', 'SAMPLE_KEY is missing from .env.test'],
      ['Stuck on story 2', 'Stuck'],
    ]);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a plan gate says how many questions are open, also none and two (AC3)', async () => {
  const project = emptyProject('proj');
  try {
    addFeature(project, 'none', { approved: false });
    addFeature(project, 'answered', { approved: false, questions: [question('q1', 'Which?', 'home')] });
    addFeature(project, 'two', { approved: false, questions: [question('q1', 'Which?'), question('q2', 'And?')] });
    const board = await boardOf(project);
    assert.deepEqual(['none', 'answered', 'two'].map((fid) => cardOf(board, fid).line),
      ['Plan ready · 0 questions open', 'Plan ready · 0 questions open', 'Plan ready · 2 questions open']);
  } finally {
    cleanup(path.dirname(project));
  }
});

test('a PR line names the number, however progress.log writes it (AC3)', async () => {
  for (const detail of ['PR 97', 'PR #97']) {
    const open = gitFixtureProject('in-pr', false);
    try {
      const log = path.join(open.folder, 'tasks', 'features', 'fpr', 'progress.log');
      fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('detail="PR #212"', `detail="${detail}"`));
      assert.equal(cardOf(await boardOf(open.folder), 'fpr').line, 'PR #97', detail);
    } finally {
      cleanup(path.dirname(open.folder));
    }
  }
});

test('a PR and a merged feature have their line and lane (AC3)', async () => {
  const open = gitFixtureProject('in-pr', false);
  const merged = gitFixtureProject('merged-today', true);
  try {
    const later = new Date(T0 + 120 * MINUTE);
    const pr = cardOf(await boardOf(open.folder, later), 'fpr');
    assert.deepEqual([pr.line, pr.lane], ['PR #212', 'inPr']);
    const done = cardOf(await boardOf(merged.folder, later), 'fdone');
    assert.deepEqual([done.line, done.lane], ['Merged 2 h ago', 'merged']);
    const old = cardOf(await boardOf(merged.folder, new Date(T0 + 72 * 60 * MINUTE)), 'fdone');
    assert.equal(old.lane, 'completed');
    assert.match(old.line ?? '', /^Merged /);
  } finally {
    cleanup(path.dirname(open.folder), path.dirname(merged.folder));
  }
});

// A run that merged without writing pr-opened: git says it is in the base, under the 7-character ids of real files.
const done = (sha: string): readonly Story[] => [
  { sid: 's10', status: 'committed', commit: sha.slice(0, 7) }, { sid: 's20', status: 'committed', commit: sha.slice(0, 7) },
];

test('a feature with every story done and its head in the base is merged without a pr-opened line (AC3)', async () => {
  const repo = tempRepoWithBranch({}, true);
  const head = repo.sha.slice(0, 7);
  try {
    addFeature(repo.folder, 'story', { stories: done(repo.sha), phase: 'shipping' });
    addFeature(repo.folder, 'panel', { stories: done(repo.sha), panelHead: head, phase: 'shipping' });
    const board = await boardOf(repo.folder);
    for (const fid of ['story', 'panel']) {
      const card = cardOf(board, fid);
      assert.deepEqual([card.line, card.lane, columnOf(board, fid)], ['Merged 5 min ago', 'merged', 'merged'], fid);
    }
    assert.equal(board.slots.inUse, 0);
    const later = await boardOf(repo.folder, new Date(T0 + 48 * 60 * MINUTE));
    assert.equal(columnOf(later, 'story'), 'completed');
    assert.deepEqual(board.warnings, []);
  } finally {
    cleanup(path.dirname(repo.folder));
  }
});

test('without a pr-opened line, a feature with a story left or a head not in the base stays where it was (AC3)', async () => {
  const merged = tempRepoWithBranch({}, true);
  const open = tempRepoWithBranch({}, false);
  try {
    const first: Story = { sid: 's10', status: 'committed', commit: merged.sha.slice(0, 7) };
    addFeature(merged.folder, 'pending', { stories: [first, { sid: 's20', status: 'pending' }], panelHead: merged.sha });
    addFeature(merged.folder, 'running', { stories: [first, { sid: 's20', status: 'running', step: 'code' }] });
    addFeature(merged.folder, 'skipped', { stories: [{ sid: 's10', status: 'skipped' }], panelHead: merged.sha });
    addFeature(open.folder, 'unmerged', { stories: done(open.sha) });
    addFeature(open.folder, 'asks', { stories: done(open.sha), questions: [question('q1', 'Which?')] });
    // A story with no save keeps the Feature open: one skipped, and ones whose commit is in no repository, although the
    // panel's head is in the base.
    addFeature(merged.folder, 'skipped-one', { stories: [first, { sid: 's20', status: 'skipped' }], panelHead: merged.sha });
    addFeature(merged.folder, 'unsaved', { stories: COMMITTED, panelHead: merged.sha });
    ownFolder(merged.folder, ...['pending', 'running', 'skipped', 'skipped-one', 'unsaved'].map((fid) => `feature/${fid}-work`));
    ownFolder(open.folder, 'feature/unmerged-work', 'feature/asks-work');
    const inMerged = await boardOf(merged.folder);
    for (const fid of ['pending', 'running', 'skipped', 'skipped-one', 'unsaved']) assert.equal(columnOf(inMerged, fid), 'running', fid);
    assert.equal(inMerged.slots.inUse, 5);
    const inOpen = await boardOf(open.folder);
    assert.deepEqual(['unmerged', 'asks'].map((fid) => [columnOf(inOpen, fid), cardOf(inOpen, fid).lane]),
      [['running', 'running'], ['needsYou', 'running']]);
    assert.equal(inOpen.slots.inUse, 2);
    assert.deepEqual([...inMerged.warnings, ...inOpen.warnings], []);
  } finally {
    cleanup(path.dirname(merged.folder), path.dirname(open.folder));
  }
});

// What asks for the person is checked apart from the column, so it also takes a Feature out of Merged.
test('an open question or a live run that waits takes a Feature out of Merged (AC4)', async () => {
  const merged = tempRepoWithBranch({}, true);
  const open = tempRepoWithBranch({}, false);
  try {
    const boardWith = async (folder: string, sha: string) => {
      addFeature(folder, 'asks', { stories: done(sha), questions: [question('q1', 'Which?')] });
      addFeature(folder, 'live', { stories: done(sha), phase: 'reviewing' });
      addFeature(folder, 'waits', { stories: done(sha), phase: 'reviewing' });
      return buildBoard([{ id: 'proj', path: folder }], {
        now: NOW, workerRuns: new Set(['proj/live', 'proj/waits']),
        live: new Map([['proj/live', { kind: 'busy' }], ['proj/waits', { kind: 'waiting', lastMessage: 'Shall I go on?' }]]),
      });
    };
    ownFolder(open.folder, 'feature/asks-work');
    const board = await boardWith(open.folder, open.sha);
    assert.deepEqual(['asks', 'live', 'waits'].map((fid) => [columnOf(board, fid), cardOf(board, fid).lane]),
      [['needsYou', 'running'], ['running', 'running'], ['needsYou', 'running']]);
    assert.equal(cardOf(board, 'asks').need?.text, 'Which?');
    assert.equal(cardOf(board, 'waits').lastMessage, 'Shall I go on?');
    const after = await boardWith(merged.folder, merged.sha);
    assert.deepEqual(['asks', 'live', 'waits'].map((fid) => [columnOf(after, fid), cardOf(after, fid).lane]),
      [['needsYou', 'merged'], ['merged', 'merged'], ['needsYou', 'merged']]);
  } finally {
    cleanup(path.dirname(merged.folder), path.dirname(open.folder));
  }
});

test('a feature that waits on one merged without a pr-opened line waits until that one is said finished (AC5)', async () => {
  const repo = tempRepoWithBranch({}, true);
  try {
    addFeature(repo.folder, 'shipped', { stories: done(repo.sha), phase: 'shipping' });
    addIssue(repo.folder, 'next', 'Waiting feature', ['shipped']);
    const board = await boardOf(repo.folder);
    const shipped = cardOf(board, 'shipped');
    assert.deepEqual([columnOf(board, 'shipped'), shipped.lane], ['needsYou', 'merged'], 'git says it is merged');
    assert.equal(shipped.need?.kind, 'finished');
    assert.match(cardOf(board, 'next').line, /^Starts after .+ is /);
  } finally {
    cleanup(path.dirname(repo.folder));
  }
});

test('slots in use counts started features (AC3)', async () => {
  const project = emptyProject('proj');
  const open = gitFixtureProject('in-pr', false);
  const merged = gitFixtureProject('merged-today', true);
  const running = (n: number): void => addFeature(project, `run${n}`, { stories: atStep('code') });
  try {
    addFeature(project, 'writing', { approved: false, gateShown: false });
    addFeature(project, 'gate', { approved: false });
    addFeature(project, 'ready', {});
    const inUse = async () => (await buildBoard(
      [{ id: 'proj', path: project }, { id: 'open', path: open.folder }, { id: 'done', path: merged.folder }],
      { now: NOW, workerRuns: none },
    )).slots;
    assert.deepEqual(await inUse(), { inUse: 0, total: 5 }, 'planning, a PR and a merged one use none');
    running(1);
    addFeature(project, 'asks', { stories: atStep('code'), questions: [question('q1', 'Which?')] });
    assert.deepEqual(await inUse(), { inUse: 2, total: 5 });
    addFeature(project, 'stuck', { stories: [{ sid: 's10', status: 'stuck' }] });
    addFeature(project, 'panel', { stories: COMMITTED, phase: 'reviewing' });
    addFeature(project, 'quiet', { stories: atStep('code'), ts: T0 - 120 * MINUTE });
    assert.deepEqual(await inUse(), { inUse: 5, total: 5 });
    running(2);
    assert.deepEqual(await inUse(), { inUse: 6, total: 5 }, 'the real number, also above the total');
  } finally {
    cleanup(path.dirname(project), path.dirname(open.folder), path.dirname(merged.folder));
  }
});

test('GET /api/board gives the total from settings.json and counts every project, also when filtered (AC3)', async () => {
  const alpha = emptyProject('alpha');
  const beta = emptyProject('beta');
  // The spawned worker reads the real clock, so these have just taken a step.
  addFeature(alpha, 'one', { stories: atStep('code'), ts: Date.now() });
  addFeature(beta, 'two', { stories: atStep('code'), ts: Date.now() });
  addFeature(alpha, 'terminal', { stories: atStep('code'), ts: Date.now() });
  // Only the worker's own runs hold a slot; `terminal` is a build of a terminal session.
  const paused = (project: string, fid: string, n: number) =>
    ({ project, fid, run: `00000000-0000-4000-8000-00000000000${n}`, pid: 2 ** 30 + n, state: 'ended', control: 'paused' });
  const runs = JSON.stringify({ runs: [paused('alpha', 'one', 1), paused('beta', 'two', 2)] });
  try {
    for (const [settings, total] of [[null, 5], ['{"slots":3}', 3]] as const) {
      const home = tempHome();
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'runs.json'), runs);
      if (settings !== null) fs.writeFileSync(path.join(home, 'settings.json'), settings);
      const worker = await spawnWorker({ home });
      try {
        for (const folder of [alpha, beta]) assert.equal((await postJson(worker.port, '/api/projects', { path: folder })).status, 201);
        const all = (await request(worker.port, 'GET', '/api/board')).json as Board;
        assert.deepEqual(all.slots, { inUse: 2, total });
        const one = (await request(worker.port, 'GET', '/api/board?project=alpha')).json as Board;
        assert.deepEqual(one.slots, { inUse: 2, total }, 'slots stay machine-wide');
        assert.equal(cardOf(one, 'terminal').line, 'Story 2 · writing code');
      } finally {
        await worker.stop();
        cleanup(path.dirname(home));
      }
    }
  } finally {
    cleanup(path.dirname(alpha), path.dirname(beta));
  }
});

test('a symbolic link in place of review/status.log or review/ is not followed (AC3)', async (t) => {
  const project = emptyProject('proj');
  const outside = emptyProject('outside');
  try {
    fs.writeFileSync(path.join(outside, 'status.log'), 'check=security findings=0 result=clean updated=2026-12-10T10:00:00Z\n');
    addFeature(project, 'byfile', { stories: COMMITTED, phase: 'reviewing' });
    addFeature(project, 'bydir', { stories: COMMITTED, phase: 'reviewing' });
    const review = path.join(project, 'tasks', 'features', 'byfile', 'review');
    fs.mkdirSync(review);
    try {
      fs.symlinkSync(path.join(outside, 'status.log'), path.join(review, 'status.log'), 'file');
      fs.symlinkSync(outside, path.join(project, 'tasks', 'features', 'bydir', 'review'), 'junction');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      t.skip('this system does not allow a symbolic link');
      return;
    }
    const board = await boardOf(project);
    for (const fid of ['byfile', 'bydir']) {
      assert.doesNotMatch(cardOf(board, fid).line ?? '', /1 check/, `${fid}: the linked file is not counted`);
      assert.ok(
        board.warnings.some((w) => w.includes(`features/${fid}/review`) && w.includes('symbolic link')),
        `${fid}: a warning names the link: ${JSON.stringify(board.warnings)}`,
      );
    }
  } finally {
    cleanup(path.dirname(project), path.dirname(outside));
  }
});
