// What a card says of a program that was left on, as it could not be proven to be part of the run (Windows only, but
// saved with the run, so that it is tried on every platform). Everything is read from the worker's files, as after a
// restart of the worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Placed } from '../lib/board-classify.js';
import { withTracker } from '../lib/board-tracker.js';
import { recheckLeftOn } from '../lib/leftovers.js';
import { readRuns } from '../lib/runs-file.js';
import type { RunEntry } from '../lib/runs-file.js';
import { upNextView } from '../lib/up-next-view.js';
import { cleanup, spawnWorker, tempHome } from './helpers.js';
import { cardOf } from './queue-helpers.js';
import { runProject, saveFirstRun } from './run-helpers.js';
import { writeProjectsFile } from './sse.js';

const RUN: RunEntry = { project: 'proj', fid: 'F1', run: '11111111-2222-4333-8444-555555555555', pid: 4242, state: 'ended', control: 'paused' };
const ONE = 'This program may still be running: node (process 1234). It could not be proven to be part of this run, so it was left on.';
const TWO = 'These programs may still be running: node (process 1234), process 1235. They could not be proven to be part of this run, so they were left on.';

const placed = (fid: string, column: Placed['column'], status: string): Placed => ({
  column,
  card: {
    project: 'proj', fid, title: fid, status, dot: 'hollow', stories: [], readOnly: false, readOnlyReason: null, stale: false,
    line: status, lane: column === 'needsYou' ? 'running' : column, waitsOn: null, need: null, position: null, control: null, lastMessage: null,
  },
});

// The status of each card, by Feature, with the run of F1 saved as `run`; F2 has none.
function statuses(run: RunEntry, column: Placed['column'], queue: readonly object[] = []): Readonly<Record<string, string>> {
  const project = runProject('proj', { F1: {}, F2: {} });
  const home = tempHome();
  try {
    writeProjectsFile(home, [{ id: 'proj', path: project }]);
    saveFirstRun(home, run);
    fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items: queue }));
    const view = upNextView(home, { reasons: new Map(), notes: new Map() });
    const cards = withTracker({ id: 'proj', path: project }, [placed('F1', column, 'Paused'), placed('F2', column, 'Paused')], [], view);
    return Object.fromEntries(cards.map(({ card }) => [card.fid, card.status]));
  } finally {
    cleanup(path.dirname(home), path.dirname(project));
  }
}

test('the card of a run says which program was left on, in whatever column it is; no other card does', () => {
  for (const column of ['needsYou', 'running', 'inPr', 'merged'] as const) {
    assert.deepEqual(statuses({ ...RUN, leftOn: ['node (process 1234)'] }, column), { F1: `Paused · ${ONE}`, F2: 'Paused' }, column);
  }
  assert.equal(statuses({ ...RUN, leftOn: ['node (process 1234)', 'process 1235'] }, 'running').F1, `Paused · ${TWO}`);
});

test('a parked Feature says it as well', () => {
  const parked = [{ project: 'proj', fid: 'F1', parked: true, resume: true }];
  assert.match(statuses({ ...RUN, control: 'parked', leftOn: ['node (process 1234)'] }, 'running', parked).F1 ?? '', new RegExp(`^Parked by you.* · ${ONE.replace(/[().]/g, '\\$&')}$`));
});

test('a run that left nothing on changes no card', () => {
  assert.deepEqual(statuses(RUN, 'running'), { F1: 'Paused', F2: 'Paused' });
});

test('the card names the first five programs and says how many more there are', () => {
  const seven = ['process 1', 'process 2', 'process 3', 'process 4', 'process 5', 'process 6', 'process 7'];
  const said = (list: string) => `Paused · These programs may still be running: ${list}. They could not be proven to be part of this run, so they were left on.`;
  assert.equal(statuses({ ...RUN, leftOn: seven }, 'running').F1, said('process 1, process 2, process 3, process 4, process 5 and 2 more'));
  assert.equal(statuses({ ...RUN, leftOn: seven.slice(0, 5) }, 'running').F1, said('process 1, process 2, process 3, process 4, process 5'));
});

// What is saved of each run after the check, by Feature, and how often the process table was asked for.
async function rechecked(runs: readonly RunEntry[], now: ReadonlySet<string> | null) {
  const home = tempHome();
  let reads = 0;
  try {
    for (const run of runs) saveFirstRun(home, run);
    await recheckLeftOn(home, async () => {
      reads += 1;
      return now;
    });
    return { reads, saved: Object.fromEntries(readRuns(home).map(({ fid, state, control, leftOn }) => [fid, [state, control, leftOn]])) };
  } finally {
    cleanup(path.dirname(home));
  }
}

test('a program that has gone, or whose id another one has now, is taken off the saved runs, with one look for all', async () => {
  const runs = [
    { ...RUN, leftOn: ['node (process 1)', 'My App (process 2)'] },
    { ...RUN, fid: 'F2', leftOn: ['node (process 3)'] },
    { ...RUN, fid: 'F3', leftOn: ['node (process 4)'] },
  ];
  // Process 3 is another program now, and process 1 has gone.
  const found = await rechecked(runs, new Set(['My App (process 2)', 'notepad (process 3)', 'node (process 4)']));
  assert.deepEqual(found, {
    reads: 1,
    saved: { F1: ['ended', 'paused', ['My App (process 2)']], F2: ['ended', 'paused', undefined], F3: ['ended', 'paused', ['node (process 4)']] },
  });
});

test('every note is kept when the process table cannot be read, and none is looked for when there is none', async () => {
  assert.deepEqual(await rechecked([{ ...RUN, leftOn: ['node (process 1)'] }], null), { reads: 1, saved: { F1: ['ended', 'paused', ['node (process 1)']] } });
  assert.deepEqual(await rechecked([RUN, { ...RUN, fid: 'F2', state: 'running' }], new Set()), { reads: 0, saved: { F1: ['ended', 'paused', undefined], F2: ['running', 'paused', undefined] } });
});

test('a worker that starts takes the note of a program that has gone off the card, and keeps that of one still there', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  const home = tempHome();
  // This test's own process; only Windows gives its name.
  const own = process.platform === 'win32' ? `${path.basename(process.execPath, '.exe')} (process ${process.pid})` : `process ${process.pid}`;
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  saveFirstRun(home, { ...RUN, leftOn: [own] });
  saveFirstRun(home, { ...RUN, fid: 'F2', leftOn: [`gone (process ${2 ** 30})`] });
  const worker = await spawnWorker({ home });
  try {
    assert.ok((await cardOf(worker.port, 'proj', 'F1')).status.includes(own));
    assert.equal((await cardOf(worker.port, 'proj', 'F2')).status, 'Paused');
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(project));
  }
});

// The card of F1 as the board gets it, in the column given, with a need when it asks for the person.
function noted(column: Placed['column'], queue: readonly object[] = []) {
  const project = runProject('proj', { F1: {} });
  const home = tempHome();
  try {
    writeProjectsFile(home, [{ id: 'proj', path: project }]);
    saveFirstRun(home, { ...RUN, leftOn: ['node (process 1234)'], ...(queue.length === 0 ? {} : { control: 'parked' }) });
    fs.writeFileSync(path.join(home, 'queue.json'), JSON.stringify({ items: queue }));
    const view = upNextView(home, { reasons: new Map(), notes: new Map() });
    const asks = column === 'needsYou' ? { kind: 'question' as const, text: 'Which?', body: '1 of 1 open question', answers: [], ids: ['proj/F1/question:q1'] } : null;
    const made = placed('F1', column, 'Paused');
    const [first] = withTracker({ id: 'proj', path: project }, [{ ...made, card: { ...made.card, need: asks } }], [], view);
    assert.ok(first);
    return first.card;
  } finally {
    cleanup(path.dirname(home), path.dirname(project));
  }
}

test('the note is in the line too (AC11)', () => {
  for (const column of ['needsYou', 'upNext', 'running', 'inPr', 'merged'] as const) {
    assert.equal(noted(column).line, `Paused · ${ONE}`, column);
  }
  const parked = noted('running', [{ project: 'proj', fid: 'F1', parked: true, resume: true }]).line;
  assert.ok(parked.startsWith('Parked by you') && parked.endsWith(` · ${ONE}`), `parked: ${parked}`);
});

test("the note is in the need's body too (AC11)", () => {
  assert.equal(noted('needsYou').need?.body, `1 of 1 open question · ${ONE}`);
});
