// lib/spawn.ts ending a tree on a stand-in system, so that a process table that cannot be read, and the signals of both
// kinds of system, are tried on every platform with no real process at risk (story 6j2Vj97wM9MgP5PR: AC5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endTree, trackTree } from '../lib/spawn.js';
import type { System } from '../lib/spawn.js';
import type { Proc } from '../lib/process-family.js';

// No process has this id.
const PID = 2 ** 30;

// `tables` are given one per read, the last one for good; null is a table that cannot be read.
function standIn(windows: boolean, ...tables: (readonly Proc[] | null)[]) {
  const signalled: number[] = [];
  let reads = 0;
  const system: System = {
    windows,
    table: async () => tables[Math.min(reads++, tables.length - 1)] ?? null,
    signal: (id) => void signalled.push(id),
    taskkill: async (ids) => {
      signalled.push(...ids);
      return { code: 0, stdout: '', stderr: '' };
    },
    groupLeft: () => false,
  };
  return { system, signalled };
}

const UNREAD = /process table could not be read/;

for (const windows of [false, true]) {
  const name = windows ? 'Windows' : 'POSIX';

  test(`${name}: an exited program is never signalled by its id when the table cannot be read, however often tried`, async () => {
    const { system, signalled } = standIn(windows, null);
    const tree = trackTree(PID, () => true, system);
    assert.match(String(await tree.end()), UNREAD);
    assert.match(String(await tree.end()), UNREAD);
    assert.deepEqual(signalled, []);
    assert.match(String(await endTree(PID, { exited: () => true }, system)), UNREAD);
    assert.deepEqual(signalled, []);
  });

  test(`${name}: a program that is still on is ended by its id when the table cannot be read`, async () => {
    const { system, signalled } = standIn(windows, null);
    assert.match(String(await endTree(PID, { exited: () => false }, system)), UNREAD);
    assert.ok(signalled.includes(windows ? PID : -PID), `signalled: ${signalled.join(', ')}`);
  });

  test(`${name}: a program that exits while it is being ended is not signalled by its id afterwards`, async () => {
    const { system, signalled } = standIn(windows, null);
    let exited = false;
    const signal = system.signal;
    const taskkill = system.taskkill;
    const dies: System = {
      ...system,
      signal: (id, how) => {
        signal(id, how);
        exited = true;
      },
      taskkill: async (ids) => {
        exited = true;
        return taskkill(ids);
      },
    };
    await endTree(PID, { exited: () => exited }, dies);
    assert.equal(signalled.length, 1, `signalled: ${signalled.join(', ')}`);
  });

  test(`${name}: a program that exits while the first table is read still has its child ended`, async () => {
    const group = (id: number) => (windows ? {} : { pgid: id });
    // The child leads a group of its own, so only the table leads to it.
    const both: readonly Proc[] = [
      { pid: PID, ppid: 1, ...group(PID), started: 5 },
      { pid: PID + 1, ppid: PID, ...group(PID + 1), started: 6 },
    ];
    const { system, signalled } = standIn(windows, both, []);
    let exited = false;
    const exitsMeanwhile: System = {
      ...system,
      table: async () => {
        const table = await system.table();
        exited = true;
        return table;
      },
    };
    assert.equal(await endTree(PID, { exited: () => exited }, exitsMeanwhile), null);
    assert.deepEqual(signalled, windows ? [PID, PID + 1] : [-PID, -(PID + 1)]);
  });
}

// Processes whose dead parent had the program's id, and no saying when the program started: none of them is its own.
for (const windows of [false, true]) {
  test(`${windows ? 'Windows' : 'POSIX'}: an exited program that was never seen, with no start time, takes no process`, async () => {
    const orphans: readonly Proc[] = [{ pid: PID + 1, ppid: PID, started: 5 }, { pid: PID + 2, ppid: PID + 1, started: 6 }];
    const { system, signalled } = standIn(windows, orphans);
    assert.equal(await endTree(PID, { exited: () => true }, system), null);
    assert.deepEqual(signalled, []);
  });
}
