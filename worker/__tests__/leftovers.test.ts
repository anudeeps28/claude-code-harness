// lib/leftovers.ts: whether the process that has a saved run's id is still that run's program, on a stand-in system, so
// that a crash, a restart of the computer and a process nobody may read are tried on every platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { endLeftover } from '../lib/leftovers.js';
import type { Probe } from '../lib/leftovers.js';
import { readRuns, readSavedRuns } from '../lib/runs-file.js';
import type { RunEntry } from '../lib/runs-file.js';
import type { Spawned } from '../lib/spawn.js';
import { cleanup, tempHome } from './helpers.js';
import { saveFirstRun } from './run-helpers.js';

const RUN = '11111111-2222-4333-8444-555555555555';
const PID = 4242;
const OWNER = 4300;
const SAVED = Date.parse('2026-12-23T10:00:00Z');
const HOUR = 3600000;
const LINE = `claude --session-id ${RUN}`;
const ENTRY: RunEntry = { project: 'proj', fid: 'F1', run: RUN, pid: PID, state: 'running', startedBy: SAVED, boot: 'boot-1' };

const started = (at: number) => ({ state: 'read' as const, line: String(at), started: at, at });

// Ends the leftover of `entry` on a system that answers `over`; by default the program is there, readable and ours.
async function leftover(over: Partial<Probe>, entry: RunEntry = ENTRY) {
  const home = tempHome();
  const ended: { readonly pid: number; readonly started: number | undefined }[] = [];
  const probe: Probe = {
    startOf: async () => started(SAVED - 50),
    commandLineOf: async () => ({ state: 'read', line: LINE }),
    refused: () => false,
    bootId: async () => 'boot-1',
    groupLeft: () => false,
    groupInTable: async () => false,
    endTree: async (pid: number, of: Spawned) => {
      ended.push({ pid, started: of.started });
      return { why: null, leftOn: [] };
    },
    leftBy: async () => [],
    ...over,
  };
  try {
    saveFirstRun(home, entry);
    fs.utimesSync(path.join(home, 'runs.json'), new Date(SAVED), new Date(SAVED));
    const why = await endLeftover(home, entry, probe);
    const [saved] = readRuns(home);
    return { why, ended, state: saved?.state, ...(saved?.leftOn === undefined ? {} : { leftOn: saved.leftOn }) };
  } finally {
    cleanup(path.dirname(home));
  }
}

const SETTLED = { why: null, ended: [], state: 'ended' };
const unread = async () => ({ state: 'unread' as const });

test('a leftover that is the run\'s own program is ended by its id and its start', async () => {
  assert.deepEqual(await leftover({}), { why: null, ended: [{ pid: PID, started: SAVED - 50 }], state: 'ended' });
});

test('an unreadable process that started after the run was saved is another one: the run is settled, nothing is ended', async () => {
  assert.deepEqual(await leftover({ commandLineOf: unread, startOf: async () => started(SAVED + HOUR) }), SETTLED);
});

test('an entry saved without the moment goes by the time runs.json was last written', async () => {
  const { startedBy: _none, ...old } = ENTRY;
  assert.deepEqual(await leftover({ commandLineOf: unread, startOf: async () => started(SAVED + HOUR) }, old), SETTLED);
  assert.equal((await leftover({ commandLineOf: unread }, old)).state, 'running', 'one that is old enough may be ours');
  assert.equal((await leftover({}, old)).ended.length, 1, 'and its own program is still ended');
});

test('an unreadable process the system refuses to this user is not the run\'s program', async () => {
  assert.deepEqual(await leftover({ commandLineOf: unread, startOf: unread, refused: () => true }), SETTLED);
});

test('a refused process that names the session, such as a run started under sudo, keeps its run and is not ended', async () => {
  const found = await leftover({ refused: () => true });
  assert.match(String(found.why), /4242.*another user/);
  assert.deepEqual([found.ended, found.state], [[], 'running']);
});

const gone = async () => ({ state: 'gone' as const });
const UNKNOWN = [{ commandLineOf: unread, startOf: unread }, { commandLineOf: gone, startOf: gone, groupLeft: () => true }] as const;

test('what a gone program left in its group keeps the run, also when this user may not signal it', async () => {
  const over = { commandLineOf: gone, startOf: gone, groupInTable: async (pid: number) => pid === PID };
  const found = await leftover(over);
  assert.match(String(found.why), /group 4242 are still there/);
  assert.deepEqual([found.ended, found.state], [[], 'running']);
  assert.deepEqual(await leftover({ commandLineOf: gone, startOf: gone }), SETTLED, 'companion: with none left it is settled');
  assert.deepEqual(await leftover({ ...over, bootId: async () => 'boot-2' }), SETTLED, 'after a restart the group is another one');
});

test('a program left on after a crash that may not be the run\'s is saved with it, and the run is settled', async () => {
  const leftOn = ['node (process 1234)'];
  const found = await leftover({ endTree: async () => ({ why: null, leftOn }) });
  assert.deepEqual(found, { why: null, ended: [], state: 'ended', leftOn });

  // The run's own program has gone, and its id may be another's: only what still names it as its parent can be told.
  const asked: unknown[] = [];
  const leftBy = async (...of: unknown[]) => {
    asked.push(of);
    return leftOn;
  };
  const other = async () => ({ state: 'read' as const, line: 'notepad.exe' });
  for (const over of [{ commandLineOf: gone, startOf: gone }, { commandLineOf: other }, { startOf: async () => started(SAVED + HOUR) }]) {
    assert.deepEqual(await leftover({ ...over, leftBy }), { ...SETTLED, leftOn });
  }
  assert.deepEqual(asked, [[PID, SAVED], [PID, SAVED], [PID, SAVED]]);
  const kept = await leftover({ commandLineOf: unread, leftBy });
  assert.deepEqual([kept.state, kept.leftOn], ['running', undefined], 'companion: a run that stays has no such word');
});

test('nothing of a run is left once the computer has been restarted, whatever has its id or its group', async () => {
  for (const over of UNKNOWN) assert.deepEqual(await leftover({ ...over, bootId: async () => 'boot-2' }), SETTLED);
  const owned = { ...ENTRY, owner: OWNER, ownerStart: 'then' };
  assert.equal((await leftover({ startOf: unread, commandLineOf: unread, bootId: async () => 'boot-2' }, owned)).state, 'ended');
});

test('a restart that is not certain is none: the run stays, as it may only be the clock that was changed', async () => {
  const { boot: _none, ...unnamed } = ENTRY;
  const owned = { ...ENTRY, owner: OWNER, ownerStart: 'then' };
  for (const over of UNKNOWN) {
    assert.equal((await leftover(over)).state, 'running', 'the same start of the computer');
    assert.equal((await leftover({ ...over, bootId: async () => undefined })).state, 'running', 'a system that does not name it');
    assert.equal((await leftover(over, unnamed)).state, 'running', 'an entry saved without it');
  }
  assert.match(String((await leftover({ startOf: unread }, owned)).why), /another worker/);
});

test('an unreadable process that nothing tells apart from the run\'s program is not ended, and the run stays', async () => {
  for (const startOf of [unread, async () => started(SAVED - 50)]) {
    const found = await leftover({ commandLineOf: unread, startOf });
    assert.match(String(found.why), /could not be read/);
    assert.deepEqual([found.ended, found.state], [[], 'running']);
  }
});

test('a later process that names the session, such as a terminal that resumed it, is not ended', async () => {
  assert.deepEqual(await leftover({ startOf: async () => started(SAVED + HOUR) }), SETTLED);
});

test('the run\'s own program whose start cannot be read is not ended, as its id could be another\'s by then', async () => {
  const found = await leftover({ startOf: unread });
  assert.match(String(found.why), /could not be read/);
  assert.deepEqual([found.ended, found.state], [[], 'running']);
});

test('a later process with the id of the owner is no worker that owns the run', async () => {
  const startOf = (at: number) => async (pid: number) => (pid === OWNER ? started(at) : started(SAVED - 50));
  // Saved without the owner's start, by a worker that could not read it.
  const entry = { ...ENTRY, owner: OWNER };
  assert.equal((await leftover({ startOf: startOf(SAVED + HOUR) }, entry)).state, 'ended');
  assert.match(String((await leftover({ startOf: startOf(SAVED - HOUR) }, entry)).why), /another worker/);
});

test('an entry with a moment that is no number, or another field of the wrong kind, is not understood, and is kept', () => {
  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    const wrong = [{ startedBy: 'noon' }, { boot: 7 }, { leftOn: 'node' }, { leftOn: [7] }].map((field, i) => ({ ...ENTRY, fid: `F${i}`, ...field }));
    fs.writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ runs: [...wrong, { ...ENTRY, fid: 'F9', leftOn: ['node (process 7)'] }] }));
    const saved = readSavedRuns(home);
    assert.deepEqual([saved.runs.map((r) => r.fid), saved.unknown.length], [['F9'], 4]);
  } finally {
    cleanup(path.dirname(home));
  }
});
