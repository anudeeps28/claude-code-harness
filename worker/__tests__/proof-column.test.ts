// Which column a Feature is in, and whether it needs you (story 6jG5GQMCRg2xXqGR: AC1, AC3, AC4, AC7). Where a case asks
// only what follows from git's answers they are given by hand; real repositories and branch folders are used where the
// answers themselves are in question. Every expected column is written out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFeature } from '../lib/board-files.js';
import { buildBoard } from '../lib/board.js';
import type { BoardCard, BoardOptions } from '../lib/board.js';
import { proveFeature } from '../lib/proof.js';
import type { Proof } from '../lib/proof.js';
import { upNextView } from '../lib/up-next-view.js';
import { EMPTY_UP_NEXT } from '../lib/up-next-view.js';
import type { UpNextView } from '../lib/up-next-view.js';
import { cleanup, makeFolder, tempDir, tempHome } from './helpers.js';
import {
  branchOf, branchPrs, feature, gitAt, isolateHome, mergeCommit, pr, repo, save, saveIn, stateFile, worktree,
} from './proof-helpers.js';
import { writeProjectsFile } from './sse.js';

isolateHome();

const BRANCH = branchOf('F1');
const KEY = 'proj/F1';

const done = (folder: string): void => cleanup(path.dirname(folder));
const inFeature = (folder: string, name: string): string => path.join(path.dirname(stateFile(folder, 'F1')), name);

interface Shown {
  readonly column: string;
  readonly card: BoardCard;
}

// The board's card of F1, once every lookup about it has answered.
async function look(folder: string, extra: Partial<BoardOptions> = {}): Promise<Shown> {
  const facts = loadFeature(folder, 'proj', 'F1').value;
  assert.ok(facts, 'the Feature is read');
  if (extra.prove === undefined) await proveFeature({ id: 'proj', path: folder }, facts);
  const board = await buildBoard([{ id: 'proj', path: folder }], { now: new Date(), workerRuns: new Set(), ...extra });
  const found = Object.entries({ ...board.columns, completed: board.completed })
    .flatMap(([column, cards]) => cards.filter((c) => c.fid === 'F1').map((card) => ({ column, card })));
  assert.equal(found.length, 1, 'one card for F1');
  return found[0] as Shown;
}

const columnAndLane = async (folder: string, extra: Partial<BoardOptions> = {}): Promise<readonly [string, string]> => {
  const { column, card } = await look(folder, extra);
  return [column, card.lane];
};

// What the worker says of a build it started and has on.
const APP_RUN: Partial<BoardOptions> = { workerRuns: new Set([KEY]), live: new Map([[KEY, { kind: 'busy' }]]) };

// git's answers about a Feature with no work, but for what `change` says.
const answers = (change: Partial<Proof>): Proof => ({
  stories: ['S1'], there: [], missing: ['S1'], unknown: [], openPr: null, closedPr: null, mergedAt: null, whole: false,
  byLog: false, mergedPr: false, broughtByPr: false, answered: true, branch: BRANCH, started: false, saves: new Map(),
  allRead: true, ...change,
});

const saved = (...sids: readonly string[]): ReadonlyMap<string, string> => new Map(sids.map((sid) => [sid, 'a'.repeat(40)]));

// All the work of these stories is on main.
const allOnMain = (stories: readonly string[]): Partial<Proof> =>
  ({ stories, there: stories, missing: [], whole: true, mergedAt: Date.now() - 60000 });

const given = (proof: Proof): Partial<BoardOptions> => ({ prove: () => Promise.resolve(proof) });

// A project folder with no repository: what git would say is given by hand.
const bare = (): string => makeFolder(tempDir('worker-hand-'), 'proj');

type Started = 'no' | 'own branch and folder' | 'the app started it';
// [all work on main, an open PR, the build started, the column]
const ROWS: ReadonlyArray<readonly [boolean, boolean, Started, string]> = [
  [false, false, 'no', 'upNext'],
  [false, false, 'own branch and folder', 'running'],
  [false, false, 'the app started it', 'running'],
  [false, true, 'no', 'inPr'],
  [false, true, 'own branch and folder', 'inPr'],
  [false, true, 'the app started it', 'inPr'],
  [true, false, 'no', 'merged'],
  [true, false, 'own branch and folder', 'merged'],
  [true, false, 'the app started it', 'merged'],
  // An open PR means that not all of its work is in (worker/README.md: "and no PR of its branch is open").
  [true, true, 'no', 'inPr'],
  [true, true, 'own branch and folder', 'inPr'],
  [true, true, 'the app started it', 'inPr'],
];

const named = (main: boolean, open: boolean, started: Started): string =>
  `main=${main ? 'yes' : 'no'} pr=${open ? 'open' : 'no'} started=${started}`;

test('AC1 the first yes decides, whatever the card was before', async () => {
  const found: Record<string, string> = {};
  const made: string[] = [];
  try {
    for (const [main, open, started] of ROWS) {
      const folder = bare();
      made.push(folder);
      feature(folder, 'F1', { stories: ['S1'] });
      const proof = answers({
        saves: saved('S1'), ...(main ? allOnMain(['S1']) : {}), openPr: open ? 41 : null,
        started: started === 'own branch and folder',
      });
      const run = started === 'the app started it' ? APP_RUN : {};
      found[named(main, open, started)] = (await look(folder, { ...run, ...given(proof) })).column;
    }
    assert.equal(ROWS.length, 12);
    assert.deepEqual(found, Object.fromEntries(ROWS.map(([main, open, started, column]) => [named(main, open, started), column])));

    // One Feature through one column after another: what it was before plays no part.
    const folder = repo();
    made.push(folder);
    mergeCommit(folder, save(folder, BRANCH, 'S1'));
    branchPrs(folder).set(BRANCH, []);
    const work = worktree(folder, BRANCH);
    feature(folder, 'F1', { stories: ['S1'] });
    const seen = [(await look(folder)).column];
    const more = saveIn(work, null);
    seen.push((await look(folder)).column);
    gitAt(folder, ['worktree', 'remove', work]);
    seen.push((await look(folder)).column);
    mergeCommit(folder, more);
    seen.push((await look(folder)).column);
    assert.deepEqual(seen, ['merged', 'running', 'upNext', 'merged'], 'merged, a new commit, its folder removed, merged again');
  } finally {
    made.forEach(done);
  }
});

test('AC3 a planning run is no build: its card is in Up next, hollow, "Writing its plan"', async () => {
  const folder = repo();
  feature(folder, 'F1', { stories: ['S1'] });
  const state = stateFile(folder, 'F1');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('plan-approved: yes', 'plan-approved: no').replace('gate-shown: yes\n', ''));
  branchPrs(folder);
  const upNext: UpNextView = { ...EMPTY_UP_NEXT, planning: new Set([KEY]) };
  try {
    const { column, card } = await look(folder, { ...APP_RUN, upNext });
    assert.deepEqual(
      [column, card.lane, card.dot, card.status],
      ['upNext', 'upNext', 'hollow', 'Writing its plan · plan gate next'],
    );
  } finally {
    done(folder);
  }
});

test('AC5 a story with a dot in its id is one story: saved on main, its Feature is Merged', async () => {
  const folder = repo();
  mergeCommit(folder, save(folder, BRANCH, 'S.1'));
  branchPrs(folder).set(BRANCH, []);
  // plan.md has "## Story #S.1".
  feature(folder, 'F1', { stories: ['S.1'] });
  try {
    const { column, card } = await look(folder);
    assert.deepEqual([column, card.stories.map((s) => s.bar)], ['merged', ['done']]);
  } finally {
    done(folder);
  }
});

type Lane = 'upNext' | 'running' | 'inPr' | 'merged';
type Ask = 'question' | 'plan gate' | 'stuck story' | 'stopped build';
const LANES: readonly Lane[] = ['upNext', 'running', 'inPr', 'merged'];
const ASKS: readonly Ask[] = ['question', 'plan gate', 'stuck story', 'stopped build'];

interface World {
  readonly folder: string;
  // git's answers as they stand.
  readonly proof: Proof;
}

// A Feature of two stories that belongs in `lane`, with nothing that asks for the person.
function inLane(lane: Lane): World {
  const folder = bare();
  feature(folder, 'F1', { stories: ['S1', 'S2'] });
  const both = { stories: ['S1', 'S2'], missing: ['S1', 'S2'] };
  const of: Readonly<Record<Lane, Partial<Proof>>> = {
    upNext: both,
    running: { ...both, started: true, saves: saved('S1') },
    inPr: { ...both, openPr: 41, saves: saved('S1') },
    merged: { ...allOnMain(['S1', 'S2']), saves: saved('S1', 'S2') },
  };
  return { folder, proof: answers(of[lane]) };
}

function edit(file: string, from: string, to: string): void {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${file} holds "${from}"`);
  fs.writeFileSync(file, text.replace(from, to));
}

const writeQuestion = (folder: string, answer: string | null): void =>
  fs.writeFileSync(inFeature(folder, 'questions.json'), JSON.stringify([{ id: 'q1', text: 'Which?', answer, options: [] }]));

// A planning run is no build, so one that stopped is what a stopped run in Up next is.
const stoppedIn = (lane: Lane): Partial<BoardOptions> => ({
  workerRuns: new Set([KEY]),
  upNext: {
    ...EMPTY_UP_NEXT, stopped: new Map([[KEY, undefined]]), ...(lane === 'upNext' ? { planning: new Set([KEY]) } : {}),
  },
});

interface Asked {
  readonly before: Partial<BoardOptions>;
  // Deals with it, and gives what the worker says then.
  readonly deal: () => Partial<BoardOptions>;
}

function ask(need: Ask, lane: Lane, { folder, proof }: World): Asked {
  const state = stateFile(folder, 'F1');
  const asIs = given(proof);
  if (need === 'question') {
    writeQuestion(folder, null);
    return { before: asIs, deal: () => (writeQuestion(folder, 'a'), asIs) };
  }
  if (need === 'plan gate') {
    edit(state, 'plan-approved: yes', 'plan-approved: no');
    return { before: asIs, deal: () => (edit(state, 'plan-approved: no', 'plan-approved: yes'), asIs) };
  }
  if (need === 'stuck story') {
    edit(state, 'story S2: status=pending', 'story S2: status=stuck');
    // Taken up again where nothing may be saved without starting the build; else saved.
    const deal = (): Partial<BoardOptions> => {
      if (lane !== 'upNext') return given({ ...proof, saves: saved('S1', 'S2') });
      edit(state, 'story S2: status=stuck', 'story S2: status=running');
      return asIs;
    };
    return { before: asIs, deal };
  }
  // Resumed: the program is on again, and nothing is stopped.
  const resumed: Partial<BoardOptions> = lane === 'upNext' ? { ...APP_RUN, upNext: { ...EMPTY_UP_NEXT, planning: new Set([KEY]) } } : APP_RUN;
  return { before: { ...stoppedIn(lane), ...asIs }, deal: () => ({ ...resumed, ...asIs }) };
}

const needs = (lane: Lane): readonly [string, string] => ['needsYou', lane];
const rests = (lane: Lane): readonly [string, string] => [lane, lane];

test('AC4 each of the four needs shows in every column and keeps the lane', async () => {
  const shows: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  const expectedAfter: Record<string, unknown> = {};
  const made: string[] = [];
  try {
    for (const need of ASKS) {
      for (const lane of LANES) {
        const cell = `${need} in ${lane}`;
        const world = inLane(lane);
        made.push(world.folder);
        const asked = ask(need, lane, world);
        shows[cell] = await columnAndLane(world.folder, asked.before);
        // All work on main means that every story is saved, so no story of a merged Feature is still stuck.
        expected[cell] = need === 'stuck story' && lane === 'merged' ? rests(lane) : needs(lane);
        after[cell] = await columnAndLane(world.folder, asked.deal());
        expectedAfter[cell] = rests(lane);
      }
    }
    assert.equal(Object.keys(expected).length, 16);
    assert.deepEqual(shows, expected, 'while it asks');
    assert.deepEqual(after, expectedAfter, 'once it is dealt with');
  } finally {
    made.forEach(done);
  }
});

test('AC4 a parked Feature asks for nothing, so it is never in Needs you', async () => {
  const found: Record<string, unknown> = {};
  const made: string[] = [];
  const parked: UpNextView = {
    ...EMPTY_UP_NEXT, queued: new Map([[KEY, null]]), controls: new Map([[KEY, { control: 'parked', status: 'Parked by you' }]]),
  };
  try {
    for (const lane of LANES) {
      const world = inLane(lane);
      made.push(world.folder);
      writeQuestion(world.folder, null);
      const asks = (await look(world.folder, given(world.proof))).column;
      const { column, card } = await look(world.folder, { upNext: parked, ...given(world.proof) });
      found[lane] = [asks, column, card.lane, card.need];
    }
    // Parked keeps it out of Up next and Running; work that is on main or in an open PR still shows.
    assert.deepEqual(found, {
      upNext: ['needsYou', 'parked', 'parked', null],
      running: ['needsYou', 'parked', 'parked', null],
      inPr: ['needsYou', 'inPr', 'inPr', null],
      merged: ['needsYou', 'merged', 'merged', null],
    });
  } finally {
    made.forEach(done);
  }
});

test('AC4 a live run that waits for the person, its work all on main, is in Needs you with lane merged', async () => {
  const { folder, proof } = inLane('merged');
  const waits: Partial<BoardOptions> = {
    workerRuns: new Set([KEY]), live: new Map([[KEY, { kind: 'waiting', lastMessage: 'Shall I go on?' }]]), ...given(proof),
  };
  try {
    assert.equal((await look(folder, given(proof))).column, 'merged', 'companion: all of its work is on main');
    const { column, card } = await look(folder, waits);
    assert.deepEqual([column, card.lane, card.lastMessage], ['needsYou', 'merged', 'Shall I go on?']);
    assert.deepEqual(await columnAndLane(folder, { ...APP_RUN, ...given(proof) }), ['merged', 'merged'], 'once it goes on');
  } finally {
    done(folder);
  }
});

// What a stale mark says in place of the true value, by the mark's key.
const STALE: Readonly<Record<string, string>> = {
  'plan-approved': 'no', 'gate-shown': 'no', phase: 'planning', status: 'pending', step: 'interface', commit: '0000000',
  'panel-head': '0'.repeat(40),
};
// The files of the Feature's folder that a session writes as it goes. plan.md is the plan itself, and no mark.
const MARK_FILES = ['feature-state.md', 'progress.log', 'phase.md'] as const;

type Later = 'running' | 'inPr' | 'merged';

// Every mark written, on the proof of one of the later columns.
function fullFixture(lane: Later): string {
  const folder = repo();
  const platform = branchPrs(folder);
  const first = save(folder, BRANCH, 'S1');
  const second = lane === 'merged' ? save(folder, BRANCH, 'S2') : first;
  if (lane === 'merged') mergeCommit(folder, second);
  platform.set(BRANCH, lane === 'inPr' ? [pr(41, 'open', first)] : []);
  const work = lane === 'running' ? worktree(folder, BRANCH) : path.join(path.dirname(folder), 'gone');
  const dir = path.dirname(stateFile(folder, 'F1'));
  fs.mkdirSync(dir, { recursive: true });
  const ts = '2026-12-10T10:00:00Z';
  fs.writeFileSync(path.join(dir, 'feature-state.md'), [
    '# Feature state - F1', '', 'feature: F1', 'title: Feature F1', 'run-mode: autonomous', 'plan-approved: yes', 'base: main',
    `feature-branch: ${BRANCH}`, `feature-worktree: ${work}`, 'phase: coding', `updated: ${ts}`, 'gate-shown: yes',
    `panel-head: ${second}`, '', '## Stories', '',
    `story S1: status=committed title=Story S1 blockers= commit=${first} attempts=1`,
    'story S2: status=running step=code title=Story S2 blockers= attempts=1', '',
  ].join('\n'));
  const events = [
    'event=run-started phase=planning', 'event=phase phase=coding', 'story=S1 event=story-committed phase=coding',
    'event=pr-opened phase=shipping detail="PR #9"', 'event=run-finished phase=shipping',
  ];
  fs.writeFileSync(path.join(dir, 'progress.log'), events.map((e) => `[harness] ts=${ts} feature=F1 ${e}\n`).join(''));
  fs.writeFileSync(path.join(dir, 'phase.md'), [
    'schemaVersion: 1', 'phase: coding', 'role: builder', `updated: ${ts}`, 'skill: implement', 'detail: sample', 'feature: F1', '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\n## Story #S1 — One\n\nText.\n\n## Story #S2 — Two\n\nText.\n');
  return folder;
}

interface Change {
  readonly what: string;
  readonly file: string;
  readonly text: string;
}

const isMark = (line: string): boolean => line.trim() !== '' && !line.startsWith('#');

// Every mark that the fixture wrote, line by line and value by value: taken away, and made stale where it has a value
// that can be out of date.
function changesOf(file: string, text: string): readonly Change[] {
  const lines = text.split('\n');
  const withLine = (at: number, line: string | null): string =>
    lines.flatMap((old, i) => (i !== at ? [old] : line === null ? [] : [line])).join('\n');
  return lines.flatMap((line, at) => {
    if (!isMark(line)) return [];
    const changes: Change[] = [{ what: `${file} without "${line}"`, file, text: withLine(at, null) }];
    const header = /^([A-Za-z][A-Za-z-]*): (.*)$/.exec(line);
    const stale = header === null ? undefined : STALE[header[1] as string];
    if (stale !== undefined && stale !== header?.[2]) {
      changes.push({ what: `${file} "${line}" stale`, file, text: withLine(at, `${header?.[1]}: ${stale}`) });
    }
    if (!line.startsWith('story ')) return changes;
    for (const [pair, key] of line.matchAll(/(?<= )(status|step|commit)=\S*/g)) {
      changes.push({ what: `${file} "${line}" without ${pair}`, file, text: withLine(at, line.replace(` ${pair}`, '')) });
      const old = `${key}=${STALE[key as string]}`;
      if (old !== pair) changes.push({ what: `${file} "${line}" with ${old}`, file, text: withLine(at, line.replace(pair, old)) });
    }
    return changes;
  });
}

// A home folder whose runs.json has an ended build of F1: what the worker then says of it.
function endedRun(folder: string): { readonly view: () => Partial<BoardOptions>; readonly dispose: () => void } {
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const run = { project: 'proj', fid: 'F1', run: '00000000-0000-4000-8000-000000000001', pid: 999999, state: 'ended' };
  fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs: [run] }));
  return {
    view: () => ({ workerRuns: new Set([KEY]), upNext: upNextView(home, { reasons: new Map(), notes: new Map() }) }),
    dispose: () => cleanup(path.dirname(home)),
  };
}

// The gate was shown and the file says the plan is not approved: it asks, in every column.
const asksApproval = (file: string, text: string): boolean =>
  file === 'feature-state.md' && text.includes('gate-shown: yes') && !text.includes('plan-approved: yes');

test('AC7 a missed earlier mark never blocks a later column', async () => {
  const wrong: string[] = [];
  const made: string[] = [];
  const ended: ReturnType<typeof endedRun>[] = [];
  let asking = 0;
  try {
    for (const lane of ['running', 'inPr', 'merged'] as const) {
      const folder = fullFixture(lane);
      made.push(folder);
      const run = endedRun(folder);
      ended.push(run);
      const written = Object.fromEntries(MARK_FILES.map((file) => [file, fs.readFileSync(inFeature(folder, file), 'utf8')]));
      const all = Object.values(written).join('\n');
      for (const mark of ['plan-approved: yes', 'status=running', 'status=committed', 'commit=', 'pr-opened', 'run-finished', 'panel-head:']) {
        assert.ok(all.includes(mark), `companion: the full fixture writes ${mark}`);
      }
      const changes = MARK_FILES.flatMap((file) => changesOf(file, written[file] as string));
      assert.ok(changes.length > 30, `companion: ${changes.length} changes of one mark`);
      const restore = (): void => MARK_FILES.forEach((file) => fs.writeFileSync(inFeature(folder, file), written[file] as string));
      // The log's last word of a finish places a card by itself, so each change is tried without that line too.
      const unfinished = (text: string): string => text.split('\n').filter((line) => !line.includes('event=run-finished')).join('\n');
      // With no PR at GitHub and no merge, a log that still says the run finished is the card "Finished, no PR", which is in
      // Needs you (worker/README.md, Outputs). Only the running fixture has neither.
      // `asks`: the change leaves a shown plan gate with no approval, which asks in every column (OP.6: what needs the
      // person shows until dealt with). The card is then in Needs you, with the later column as its lane.
      let asks = false;
      const check = async (what: string, extra: Partial<BoardOptions> = {}): Promise<void> => {
        const finished = lane === 'running' && fs.readFileSync(inFeature(folder, 'progress.log'), 'utf8').includes('event=run-finished');
        const { column, card } = await look(folder, extra);
        const closeTask = finished && card.status.startsWith('Finished, no PR');
        const expected = asks || closeTask ? 'needsYou' : lane;
        if (column !== expected || card.lane !== lane) wrong.push(`${lane}: ${what} -> ${column}, lane ${card.lane}`);
      };
      // An ended run gives way to the proof of a PR or a merge, whatever the log says.
      const checkBoth = async (what: string): Promise<void> => {
        await check(what);
        if (lane !== 'running') await check(`${what}, with an ended run`, run.view());
      };
      await checkBoth('every mark written');
      for (const change of changes) {
        restore();
        fs.writeFileSync(inFeature(folder, change.file), change.text);
        asks = asksApproval(change.file, change.text);
        asking += asks ? 1 : 0;
        await checkBoth(change.what);
        const log = change.file === 'progress.log' ? change.text : (written['progress.log'] as string);
        fs.writeFileSync(inFeature(folder, 'progress.log'), unfinished(log));
        await checkBoth(`${change.what}, and no run-finished line`);
      }
      // All of them together: each file is there and holds no mark at all.
      restore();
      asks = false;
      if (lane === 'running') await check('every mark written, with an ended run', run.view());
      for (const file of MARK_FILES) fs.writeFileSync(inFeature(folder, file), '');
      await checkBoth('every mark gone');
      // With no proof of a PR or a merge and no word of either, the ended run keeps its slot and asks for the person.
      if (lane === 'running') assert.deepEqual(await columnAndLane(folder, run.view()), ['needsYou', 'running']);
    }
    assert.equal(asking, 6, 'companion: for each column, the approval stale and the approval gone');
    assert.deepEqual(wrong, []);
  } finally {
    ended.forEach((run) => run.dispose());
    made.forEach(done);
  }
});

// OP.6: what needs the person "shows until dealt with". A plan whose gate was shown and that is not approved asks for its
// approval, so its card is in Needs you, with the column it belongs in as its lane.
test('AC7 a shown plan gate with no approval asks in Needs you, and keeps the later column as its lane', async () => {
  const found: Record<string, unknown> = {};
  const made: string[] = [];
  try {
    for (const lane of ['running', 'inPr', 'merged'] as const) {
      const folder = fullFixture(lane);
      made.push(folder);
      edit(inFeature(folder, 'feature-state.md'), 'plan-approved: yes', 'plan-approved: no');
      // A run that finished with no PR asks for its task to be closed instead, so the running one has not finished.
      if (lane === 'running') edit(inFeature(folder, 'progress.log'), 'event=run-finished', 'event=phase');
      const { column, card } = await look(folder);
      found[lane] = [column, card.lane, card.need?.kind];
    }
    assert.deepEqual(found, {
      running: ['needsYou', 'running', 'planGate'],
      inPr: ['needsYou', 'inPr', 'planGate'],
      merged: ['needsYou', 'merged', 'planGate'],
    });
  } finally {
    made.forEach(done);
  }
});
