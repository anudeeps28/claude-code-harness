// What a planning run's card says in Up next, and which ended runs hold a slot (story 6jG5GQMCRg2xXqGR, review: AC3, AC7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import { upNextView } from '../lib/up-next-view.js';
import type { LiveView } from '../lib/watchdog.js';
import { cleanup, tempHome } from './helpers.js';
import {
  branchOf, branchPrs, feature, isolateHome, localWorker, pr, repo, save, settles, shownBoard, stateFile,
} from './proof-helpers.js';
import { issueText, writeProjectsFile } from './sse.js';

isolateHome();

const KEY = 'proj/F1';
const RUN = { project: 'proj', fid: 'F1', run: '00000000-0000-4000-8000-000000000001', pid: process.pid };
const WRITING = 'Writing its plan · plan gate next';

const writeRuns = (home: string, runs: readonly unknown[]): void => fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs }));

// A Feature whose plan is being written: no gate yet.
function planned(folder: string): void {
  feature(folder, 'F1', { stories: ['S1'] });
  const state = stateFile(folder, 'F1');
  const text = fs.readFileSync(state, 'utf8').replace('plan-approved: yes', 'plan-approved: no').replace('gate-shown: yes\n', '');
  fs.writeFileSync(state, text.replace('phase: coding', 'phase: planning'));
}

// The board as the server builds it: Up next read from the home folder's files.
async function shown(folder: string, home: string, view?: LiveView) {
  const upNext = upNextView(home, { reasons: new Map(), notes: new Map() });
  const live = view === undefined ? new Map<string, LiveView>() : new Map([[KEY, view]]);
  const board = await buildBoard([{ id: 'proj', path: folder }], { now: new Date(), workerRuns: new Set([KEY]), upNext, live });
  const card = board.columns.upNext.find((c) => c.fid === 'F1');
  assert.ok(card, 'F1 is in Up next');
  return { card, starting: upNext.starting.has(KEY) };
}

// [what runs.json says beside "running", what the run shows, the words]
const EXACT: ReadonlyArray<readonly [Record<string, string>, LiveView, string]> = [
  [{ control: 'pausing', finishing: 'planning' }, { kind: 'busy' }, 'Pausing · finishing planning first'],
  [{ control: 'pausing', left: 'node (process 7)' }, { kind: 'busy' }, 'Pausing · a process would not stop: node (process 7)'],
  [{}, { kind: 'limit' }, 'Waiting for the usage limit to reset'],
  [{}, { kind: 'retry' }, 'Retrying a request'],
  [{}, { kind: 'command' }, 'A command is still running'],
  [{}, { kind: 'busy' }, WRITING],
];

test('AC3 a planning run that has something exact to say says it, not "Writing its plan"', async () => {
  const folder = repo();
  planned(folder);
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const found: string[][] = [];
  try {
    for (const [saved, view] of EXACT) {
      writeRuns(home, [{ ...RUN, state: 'running', kind: 'plan', ...saved }]);
      const { card, starting } = await shown(folder, home, view);
      assert.equal(starting, true, 'companion: its program is on');
      found.push([card.status, card.line]);
    }
    assert.deepEqual(found, EXACT.map(([, , words]) => [words, words]));
  } finally {
    cleanup(path.dirname(folder), path.dirname(home));
  }
});

test('AC3 a paused planning run of a Feature with an unfinished blocker says "Paused": planning waits for no blocker', async () => {
  const folder = repo();
  planned(folder);
  const tasks = path.join(folder, 'tasks', 'issues');
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(tasks, 'F0.md'), issueText('F0', 'F0'));
  fs.writeFileSync(path.join(tasks, 'F1.md'), issueText('F1', 'Feature F1').replace('blocked_by: []', 'blocked_by: [F0]'));
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  try {
    assert.match((await shown(folder, home)).card.status, /^Starts after F0 is merged/, 'companion: with no run it waits for F0');
    writeRuns(home, [{ ...RUN, state: 'ended', kind: 'plan', control: 'paused' }]);
    const { card } = await shown(folder, home);
    assert.deepEqual([card.status, card.line, card.control], ['Paused', 'Paused', 'paused']);
  } finally {
    cleanup(path.dirname(folder), path.dirname(home));
  }
});

test('AC7 an ended run with its PR open at GitHub holds no slot, also with no line in the log', async () => {
  // [the project, state of the run, what its files say beyond that, column, status]
  const cases = [
    ['ended', 'ended', {}, 'inPr', 'PR #41'],
    // Not over until CI owes nothing.
    ['owed', 'ended', { ciOwed: true }, 'needsYou', 'PR #41 · holds a slot'],
    ['paid', 'ended', { ciOwed: true, log: ['event=run-finished phase=shipping'] }, 'inPr', 'PR #41'],
    // A run that is on has not ended.
    ['on', 'running', {}, 'inPr', 'PR #41'],
  ] as const;
  const folders: Record<string, string> = {};
  for (const [id, , more] of cases) {
    const folder = repo(id);
    folders[id] = folder;
    const head = save(folder, branchOf('F1'), 'S1');
    feature(folder, 'F1', { stories: ['S1'], ...('log' in more ? { log: more.log } : {}) });
    if ('ciOwed' in more) {
      const state = stateFile(folder, 'F1');
      fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('base: main', 'base: main\nci-owed: e2e'));
    }
    branchPrs(folder).set(branchOf('F1'), [pr(41, 'open', head)]);
  }
  const worker = await localWorker(folders);
  try {
    writeRuns(worker.home, cases.map(([id, state]) => ({ ...RUN, project: id, state })));
    await settles(async () => {
      const { cards, slots } = await shownBoard(worker.port);
      const of = Object.fromEntries(cards.map((c) => [c.project, [c.column, c.status]]));
      return { of, inUse: slots.inUse };
    }, { of: Object.fromEntries(cases.map(([id, , , column, status]) => [id, [column, status]])), inUse: 2 }, 'card and slot agree');
  } finally {
    await worker.dispose();
  }
});
