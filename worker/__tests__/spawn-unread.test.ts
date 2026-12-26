// lib/spawn.ts ending a tree on a stand-in system, so that a process table that cannot be read, and the signals of both
// kinds of system, are tried on every platform with no real process at risk (story 6j2Vj97wM9MgP5PR: AC5).
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import * as spawned from '../lib/spawn.js';
import { exitOf, leftBy } from '../lib/spawn.js';
import type { Child, System } from '../lib/spawn.js';
import { killScript, readKilled, saidOf } from '../lib/windows-kill.js';
import type { Target } from '../lib/windows-kill.js';
import type { Proc } from '../lib/process-family.js';

// No process has this id.
const PID = 2 ** 30;

// `tables` are given one per read, the last one for good; null is a table that cannot be read.
function standIn(windows: boolean, ...tables: (readonly Proc[] | null)[]) {
  const signalled: number[] = [];
  const kills: (readonly Target[])[] = [];
  let reads = 0;
  const system: System = {
    windows,
    table: async () => tables[Math.min(reads++, tables.length - 1)] ?? null,
    signal: (id) => void signalled.push(id),
    taskkill: async (targets) => {
      signalled.push(...targets.map((t) => t.pid));
      kills.push(targets);
      return { code: 0, stdout: '', stderr: '', held: [], table: null };
    },
    killChild: async (id) => {
      signalled.push(id);
      return { code: 0, stdout: '', stderr: '' };
    },
    groupLeft: () => false,
  };
  return { system, signalled, kills };
}

// Why the tree is not ended; what is left on besides is looked at in the last tests only.
const endTree = async (...args: Parameters<typeof spawned.endTree>): Promise<string | null> => (await spawned.endTree(...args)).why;
const trackTree = (...args: Parameters<typeof spawned.trackTree>) => {
  const tree = spawned.trackTree(...args);
  return { end: async (): Promise<string | null> => (await tree.end()).why };
};

const UNREAD = /process table could not be read/;

for (const windows of [false, true]) {
  const name = windows ? 'Windows' : 'POSIX';

  test(`${name}: an exited program is never signalled by its id when the table cannot be read, however often tried`, async () => {
    const { system, signalled } = standIn(windows, null);
    const tree = trackTree(PID, { exited: () => true }, Date.now(), system);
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
    const { killChild } = system;
    const dies: System = {
      ...system,
      signal: (id, how) => {
        signal(id, how);
        exited = true;
      },
      killChild: async (id) => {
        exited = true;
        return killChild(id);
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

// A process that was ended is known by its id and its start: whatever has the id later is somebody else's.
for (const windows of [false, true]) {
  const name = windows ? 'Windows' : 'POSIX';
  const group = (id: number) => (windows ? {} : { pgid: id });

  test(`${name}: a later process with the id of the program is not ended for it`, async () => {
    const { system, signalled } = standIn(windows, [{ pid: PID, ppid: 1, ...group(PID), started: 900 }]);
    assert.equal(await endTree(PID, { started: 10, exited: () => true }, system), null);
    assert.deepEqual(signalled, []);
    const own = standIn(windows, [{ pid: PID, ppid: 1, ...group(PID), started: 10 }], []);
    assert.equal(await endTree(PID, { started: 10, exited: () => true }, own.system), null);
    assert.deepEqual(own.signalled, [windows ? PID : -PID], 'companion: the program itself is ended');
  });
}

test('Windows: each process is ended by its id and its start, and never with what the system finds under the id', async () => {
  const child = { pid: PID + 1, ppid: PID, started: 20 };
  // Older than the program: its parent was an earlier process with the program's id.
  const older = { pid: PID + 2, ppid: PID, started: 5 };
  const { system, kills } = standIn(true, [{ pid: PID, ppid: 1, started: 10 }, child, older], [older]);
  assert.equal(await endTree(PID, { exited: () => false }, system), null);
  assert.deepEqual(kills.map((k) => k.map(({ pid, started }) => [pid, started])), [[[PID, 10], [PID + 1, 20]]]);

  const script = killScript(kills[0] ?? [], 'C:\\Windows\\System32\\taskkill.exe');
  assert.doesNotMatch(script, /\/T\b/i, 'taskkill does not look at start times, so it is not left to find the children');
  assert.match(script, /taskkill/);
  for (const part of [PID, PID + 1, 10, 20]) assert.match(script, new RegExp(`\\b${part}\\b`), 'the script checks each id and its start');
});

test('Windows: a child started between the look and the kill is ended, an outsider under a freed id is not', async () => {
  const program = { pid: PID, ppid: 1, started: 10 };
  const shell = { pid: PID + 1, ppid: PID, started: 20 };
  const late = { pid: PID + 2, ppid: PID, started: 30 };
  const outsider = { pid: PID + 3, ppid: PID + 1, started: 31 };
  const { system, kills } = standIn(true, [program, shell], [outsider]);
  // The program is held through the kill; the shell had ended before it could be, so its id may have been given away.
  const after = [{ held: [PID], table: [late, outsider] }, { held: [PID + 2], table: [outsider] }];
  const kill = system.taskkill;
  const why = await endTree(PID, { exited: () => false }, {
    ...system,
    taskkill: async (targets) => ({ ...(await kill(targets)), ...(after[kills.length - 1] ?? { held: [], table: null }) }),
  });
  assert.equal(why, null);
  assert.deepEqual(kills.map((k) => k.map((t) => t.pid)), [[PID, PID + 1], [PID + 2]]);
});

test('Windows: what was started during a kill that took long is still ended, in one more round', async () => {
  const program = { pid: PID, ppid: 1, started: 10 };
  const late = { pid: PID + 1, ppid: PID, started: 30 };
  const { system, kills } = standIn(true, [program], []);
  const kill = system.taskkill;
  mock.timers.enable({ apis: ['Date'] });
  try {
    const why = await endTree(PID, { exited: () => false }, {
      ...system,
      taskkill: async (targets) => {
        const run = await kill(targets);
        mock.timers.tick(20000);
        return { ...run, held: targets.map((t) => t.pid), table: kills.length === 1 ? [late] : [] };
      },
    });
    assert.equal(why, null);
    assert.deepEqual(kills.map((k) => k.map((t) => t.pid)), [[PID], [PID + 1]]);
  } finally {
    mock.timers.reset();
  }
});

test('Windows: what every round of the kill said is given with what is still there, whatever taskkill answered', async () => {
  const program = { pid: PID, ppid: 1, started: 10 };
  const late = { pid: PID + 1, ppid: PID, started: 30 };
  const { system, kills } = standIn(true, [program]);
  const kill = system.taskkill;
  mock.timers.enable({ apis: ['Date'] });
  try {
    const why = await endTree(PID, { exited: () => false }, {
      ...system,
      taskkill: async (targets) => {
        const run = await kill(targets);
        // So that the wait after the kill, which the program outlives, is over at once.
        if (kills.length === 2) setImmediate(() => mock.timers.tick(20000));
        return { ...run, stderr: kills.length === 1 ? 'process 7 is not held: Access is denied\r\n' : 'second\r\n', held: [PID], table: kills.length === 1 ? [program, late] : [program] };
      },
    });
    assert.match(String(why), /still there after taskkill.*Access is denied.*second/s);
  } finally {
    mock.timers.reset();
  }
});

test('Windows: only a child started after the program was spawned is its own, not one of an earlier program with its id', async () => {
  const before = Date.parse('2026-12-23T10:00:00Z');
  const fileTime = (ms: number): number => (ms + 11644473600000) * 10000;
  const own = { pid: PID + 1, ppid: PID, started: fileTime(before + 5) };
  const older = { pid: PID + 2, ppid: PID, started: fileTime(before - 500) };
  const { system, kills } = standIn(true, [own, older], [own, older], [older]);
  // It had ended before the first look, so only the times tell its child from the other.
  const tree = trackTree(PID, { exited: () => true, until: () => before + 1000 }, before, system);
  assert.equal(await tree.end(), null);
  assert.deepEqual(kills.map((k) => k.map((t) => t.pid)), [[PID + 1]]);
});

test('Windows: a child started just before the program ended is its own, though the clocks differ by a step', async () => {
  const at = Date.parse('2026-12-23T10:00:00Z');
  const fileTime = (ms: number): number => (ms + 11644473600000) * 10000;
  const own = { pid: PID + 1, ppid: PID, started: fileTime(at + 15) };
  const later = { pid: PID + 2, ppid: PID, started: fileTime(at + 100) };
  const { system, kills } = standIn(true, [own, later], [own, later], [later]);
  const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null });
  const exit = exitOf(child as unknown as Child);
  mock.timers.enable({ apis: ['Date'], now: at });
  try {
    child.exitCode = 0;
    child.emit('exit', 0, null);
  } finally {
    mock.timers.reset();
  }
  await trackTree(PID, exit, at - 5000, system).end();
  assert.deepEqual(kills.map((k) => k.map((t) => t.pid)), [[PID + 1]]);
});

test('Windows: a kill in Constrained Language Mode says so in one sentence, and never with the text of the script', () => {
  assert.doesNotMatch(killScript([{ pid: 7, started: 10 }], 'taskkill.exe'), /Write-Error/, 'it prints the script it is in');
  assert.equal(saidOf({ code: 3, stderr: '' }), 'PowerShell is in Constrained Language Mode, so no process was held or ended');
  assert.equal(saidOf({ code: 1, stderr: 'process 7 is not held: Access is denied' }), 'process 7 is not held: Access is denied');
});

test('Windows: what the kill prints is read: the ids that were held, then the table; one that was cut off is no table', () => {
  const printed = 'held 100\r\nheld 200\r\n300 100 133000000000000000\r\n';
  assert.deepEqual(readKilled(`${printed}done\r\n`), {
    held: [100, 200], table: [{ pid: 300, ppid: 100, started: 133000000000000000 }],
  });
  assert.deepEqual(readKilled(printed), { held: [100, 200], table: null });
  assert.deepEqual(readKilled('held 100\r\ndone\r\n'), { held: [100], table: null }, 'nor is one that holds nothing');
  assert.deepEqual(readKilled(''), { held: [], table: null });
});

// The script runs on Windows only (spawn.test.ts); here only what it must contain, and in which order.
test('Windows: the kill script holds an id only by a handle it was given, says why it holds none, and ends with "done"', () => {
  const script = killScript([{ pid: 7, started: 10 }], 'C:\\Windows\\System32\\taskkill.exe');
  // Reading the property `Handle` gives nothing when Windows refuses it, and no error; its method gives the error.
  assert.doesNotMatch(script, /\$p\.Handle\b/);
  assert.match(script, /\$null -eq \$p\.get_Handle\(\)/);
  assert.doesNotMatch(script, /catch \{ \}/, 'no failure is swallowed');
  assert.match(script, /\[Console\]::Error/);
  const [language, open, kill, table, done] = ['LanguageMode', 'get_Handle', 'taskkill.exe', 'ParentProcessId', "'done'"].map((part) => script.indexOf(part)) as [number, number, number, number, number];
  assert.ok(language >= 0 && language < open && open < kill && kill < table && table < done, `in this order: ${[language, open, kill, table, done].join(', ')}`);
});

test('Windows: a process that may be somebody else\'s is left on with all it started, which is said and is no failure', async () => {
  const program = { pid: PID, ppid: 1, started: 10 };
  const app = { pid: PID + 2, ppid: PID + 1, started: 30, name: 'My App.exe' };
  const helper = { pid: PID + 3, ppid: PID + 2, started: 40, name: 'node.exe' };
  const last = { pid: PID + 4, ppid: PID + 3, started: 50 };
  // The app has gone by the last look; what it started is still there, and somebody else's is too.
  const other = { pid: PID + 5, ppid: 1, started: 60, name: 'other.exe' };
  const { system, signalled } = standIn(true, [program, { pid: PID + 1, ppid: PID, started: 20 }], [program, app, helper, last, other], [helper, last, other]);
  const warn = mock.method(console, 'warn', () => undefined);
  try {
    const tree = spawned.trackTree(PID, { exited: () => false }, Date.now(), system);
    assert.deepEqual(await tree.end(), { why: null, leftOn: [`node (process ${PID + 3})`, `process ${PID + 4}`] });
    assert.deepEqual(signalled, [PID]);
    assert.match(warn.mock.calls.map((c) => String(c.arguments[0])).join('\n'), new RegExp(`\\b${PID + 3}\\b.*\\b${PID + 4}\\b.*left on`));
  } finally {
    warn.mock.restore();
  }
});

for (const windows of [false, true]) {
  test(`${windows ? 'Windows' : 'POSIX'}: nothing is said to be left on when all of the tree is its own`, async () => {
    const group = windows ? {} : { pgid: PID };
    const table: readonly Proc[] = [{ pid: PID, ppid: 1, ...group, started: 10 }, { pid: PID + 1, ppid: PID, ...group, started: 20 }];
    const { system, signalled } = standIn(windows, table, []);
    assert.deepEqual(await spawned.endTree(PID, { exited: () => false }, system), { why: null, leftOn: [] });
    assert.ok(signalled.length > 0, 'companion: it was ended');
  });
}

test('Windows: what a program that ended in a crash may have left on is named, and nothing is ended', async () => {
  const by = Date.parse('2026-12-23T10:00:00Z');
  const at = (ms: number): number => (by + ms + 11644473600000) * 10000;
  const child = { pid: PID + 1, ppid: PID, started: at(500), name: 'node.exe' };
  const grandchild = { pid: PID + 2, ppid: PID + 1, started: at(600), name: 'esbuild.exe' };
  const older = { pid: PID + 3, ppid: PID, started: at(-60000), name: 'older.exe' };
  // The id has gone to another process since, which has started one too.
  const later = { pid: PID, ppid: 1, started: at(9000), name: 'later.exe' };
  const its = { pid: PID + 4, ppid: PID, started: at(9500), name: 'its.exe' };
  const warn = mock.method(console, 'warn', () => undefined);
  // How long the computer has been on, so that it started this long after `by`.
  const startedAfter = (ms: number) => () => (Date.now() - by - ms) / 1000;
  const uptime = mock.method(os, 'uptime', startedAfter(-60000));
  try {
    const expected = [`node (process ${PID + 1})`, `esbuild (process ${PID + 2})`];
    for (const table of [[child, grandchild, older], [child, grandchild, older, later, its]]) {
      const { system, signalled } = standIn(true, table);
      assert.deepEqual(await leftBy(PID, by, system), expected);
      assert.deepEqual(signalled, []);
    }
    assert.deepEqual(await leftBy(PID, by, standIn(false, [child]).system), [], 'elsewhere the group tells it');
    assert.equal(warn.mock.callCount(), 2, 'companion: a table that is read gives no other word');
    assert.deepEqual(await leftBy(PID, by, standIn(true, null).system), []);
    assert.match(String(warn.mock.calls[2]?.arguments[0]), UNREAD);

    // Nothing the program started outlives a restart of the computer.
    uptime.mock.mockImplementation(startedAfter(60000));
    assert.deepEqual(await leftBy(PID, by, standIn(true, [child, grandchild]).system), []);
  } finally {
    uptime.mock.restore();
    warn.mock.restore();
  }
});

test('Windows: the name of a program is asked for on one line and as UTF-8, and a system that refuses that still ends processes', () => {
  const script = killScript([{ pid: 7, started: 10 }], 'taskkill.exe');
  assert.match(script, /\(\$_\.Name -replace '\\s', ' '\)/);
  const utf8 = script.split('\n').find((line) => line.includes('OutputEncoding')) ?? '';
  assert.match(utf8, /^try \{ .*UTF8Encoding.* \} catch \{ .+ \}$/);
  assert.ok(script.indexOf('LanguageMode') < script.indexOf(utf8) && script.indexOf(utf8) < script.indexOf('ParentProcessId'), 'after the check of the mode, before anything is printed');
});

test('Windows: a query that fails in the kill script prints only its message', () => {
  assert.match(killScript([{ pid: 7, started: 10 }], 'taskkill.exe'), /^trap \{ \[Console\]::Error\.WriteLine\(\$_\.Exception\.Message\); exit 1 \}$/m);
});

test('POSIX: a later process group with the id of the program\'s is not waited for', async () => {
  const stranger = { pid: PID, ppid: 1, pgid: PID, started: 900 };
  const { system, signalled } = standIn(false, [stranger]);
  assert.equal(await endTree(PID, { started: 10, exited: () => true }, { ...system, groupLeft: () => true }), null);
  // Its leader has gone too: the group was seen to be another's or empty before, so what is in it now is not ours.
  const later = standIn(false, [], [{ pid: PID + 1, ppid: 1, pgid: PID, started: 901 }]);
  const tree = trackTree(PID, { exited: () => true }, Date.now(), later.system);
  assert.equal(await tree.end(), null);
  assert.deepEqual([...signalled, ...later.signalled], []);
});

test('POSIX: a group of an exited program whose start was never known may be its own, so it is said to be left', async () => {
  const { system, signalled } = standIn(false, [{ pid: PID + 1, ppid: 1, pgid: PID, started: 5 }]);
  assert.match(String(await endTree(PID, { exited: () => true }, { ...system, groupLeft: () => true })), /still there/);
  assert.deepEqual(signalled, []);
});
