// lib/process-family.ts: which lines of the process table are one program's, on made-up tables, so that no real process
// is at risk (story 6j2Vj97wM9MgP5PR: AC5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundOf, familyOf, readCim, readPs, readStat, statStarted, titleOf, withStarted } from '../lib/process-family.js';
import type { Proc } from '../lib/process-family.js';

const ROOT = 100;
const SELF = 50;
const proc = (pid: number, ppid: number, pgid: number, started: number): Proc => ({ pid, ppid, pgid, started });

const ids = (table: readonly Proc[], seen: ReadonlyMap<number, number> = new Map()) =>
  familyOf(table, ROOT, seen, SELF).members.map((p) => p.pid).sort((a, b) => a - b);

const WORKER = proc(SELF, 1, SELF, 1);
const PROGRAM = proc(ROOT, SELF, ROOT, 10);
// A shell in a group of its own, and what it runs.
const SHELL = proc(200, ROOT, 200, 20);
const SLEEP = proc(201, 200, 200, 21);
const FOREIGN = proc(300, 1, 300, 30);

test('the program, its children in groups of their own and theirs are one family; nothing else is', () => {
  assert.deepEqual(ids([WORKER, PROGRAM, SHELL, SLEEP, FOREIGN]), [100, 200, 201]);
});

test('what was seen is still found once its parents have gone', () => {
  const first = familyOf([WORKER, PROGRAM, SHELL], ROOT, new Map(), SELF);
  // The program and the shell have gone; a process started since stands in the shell's group, with no parent left.
  const orphan = proc(201, 1, 200, 21);
  assert.deepEqual(ids([WORKER, orphan, FOREIGN], first.seen), [201]);
});

test('a later process with a reused id is never taken, nor what it started', () => {
  const { seen } = familyOf([WORKER, PROGRAM, SHELL, SLEEP], ROOT, new Map(), SELF);
  const reusedRoot = proc(ROOT, 1, ROOT, 900);
  const reusedShell = proc(200, 1, 200, 901);
  const theirs = [proc(400, ROOT, ROOT, 902), proc(401, 200, 200, 903)];
  assert.deepEqual(ids([WORKER, reusedRoot, reusedShell, ...theirs], seen), []);
});

test('a child that is older than its parent was started by an earlier process with that id', () => {
  assert.deepEqual(ids([WORKER, PROGRAM, proc(500, ROOT, 500, 5)]), [100]);
});

test('a program that ended before it was ever seen: only what stayed in its group or under it is taken', () => {
  assert.deepEqual(ids([WORKER, proc(600, 1, ROOT, 40), FOREIGN], new Map([[ROOT, 0]])), [600]);
});

// Windows keeps a dead parent's id for good: these three are older than the program that now has the id.
const OLD = [proc(700, ROOT, 700, 5), proc(701, 700, 700, 6)];

test('a program never seen and gone takes no older process whose dead parent had its id', () => {
  assert.deepEqual(familyOf([WORKER, ...OLD, FOREIGN], ROOT, new Map(), SELF).members, []);
});

const SPAWNED = Date.parse('2026-12-23T10:00:00.400Z');

test('ps: the bound allows for start times in whole seconds, so a child started just after the root is found', () => {
  const at = (second: string) => readPs(`  700   ${ROOT}   700 S    Wed Dec 23 ${second} 2026\n`)[0] as Proc;
  const from = boundOf('ps', SPAWNED);
  const found = (p: Proc) => familyOf([WORKER, p], ROOT, new Map(), SELF, from).members.length;
  assert.equal(found(at('10:00:00')), 1, 'a child of the same second');
  assert.equal(found(at('09:59:50')), 0, 'an orphan from before the spawn');
});

test('Windows: the bound is in the units of its creation times', () => {
  const fileTime = (ms: number): number => (ms + 11644473600000) * 10000;
  // The system's clock ticks every 16 ms or so: a program can seem to have started just before it was spawned.
  const at = [[700, 5], [701, -15], [800, -60000], [801, -100]] as const;
  const table = readCim(at.map(([pid, after]) => `${pid} ${ROOT} ${fileTime(SPAWNED + after)}\n`).join(''));
  const found = familyOf([WORKER, ...table], ROOT, new Map(), SELF, boundOf('cim', SPAWNED)).members;
  assert.deepEqual(found.map((p) => p.pid), [700, 701]);
});

test('/proc: the bound is the start the root\'s own stat line gives, also once it has ended', () => {
  const stat = (state: string, started: number) => `${ROOT} (node) ${state} 50 100 100 ${'0 '.repeat(15)}${started} 0`;
  assert.equal(statStarted(stat('Z', 777)), 777);
  const table = [WORKER, proc(700, 1, ROOT, 778), proc(800, ROOT, 800, 700)];
  assert.deepEqual(familyOf(table, ROOT, new Map(), SELF, statStarted(stat('S', 777))).members.map((p) => p.pid), [700]);
});

// Windows: no groups, a dead parent's id stays on its children, and an id is given away as soon as it is free.
const win = (pid: number, ppid: number, started: number): Proc => ({ pid, ppid, started });
const RUNNING = [win(SELF, 1, 1), win(ROOT, SELF, 10)];
const names = (procs: readonly Proc[]) => procs.map((p) => p.pid);

test('Windows: an app whose launcher had the id of a member that has ended is no member, nor at the next look', () => {
  const first = familyOf([...RUNNING, win(200, ROOT, 20)], ROOT, new Map(), SELF);
  assert.deepEqual(names(first.members), [ROOT, 200], 'companion: the shell is a member while it is on');
  // Between two looks the shell ended, a launcher got its id, started the app and ended.
  const second = familyOf([...RUNNING, win(300, 200, 90)], ROOT, first.seen, SELF);
  assert.deepEqual([names(second.members), names(second.unsure)], [[ROOT], [300]]);
  assert.deepEqual(names(familyOf([...RUNNING, win(300, 200, 90)], ROOT, second.seen, SELF).members), [ROOT]);
});

test('Windows: what a member started before it ended stays a member, and so does what that starts', () => {
  const first = familyOf([...RUNNING, win(200, ROOT, 20), win(201, 200, 21)], ROOT, new Map(), SELF);
  const second = familyOf([...RUNNING, win(201, 200, 21), win(202, 201, 95)], ROOT, first.seen, SELF);
  assert.deepEqual(names(second.members), [ROOT, 201, 202]);
});

test('Windows: once the program has ended, only what was started while it had its id is taken', () => {
  const { seen } = familyOf(RUNNING, ROOT, new Map(), SELF);
  const table = [win(SELF, 1, 1), win(400, ROOT, 50), win(401, ROOT, 51)];
  assert.deepEqual(names(familyOf(table, ROOT, seen, SELF, undefined, { until: 50 }).members), [400]);
  assert.deepEqual(names(familyOf(table, ROOT, seen, SELF).members), [400, 401], 'nobody else can have the id while its exit is not known');
});

test('Windows: a child of an ended member whose id was kept is a member', () => {
  const { seen } = familyOf([...RUNNING, win(200, ROOT, 20)], ROOT, new Map(), SELF);
  const table = [...RUNNING, win(300, 200, 90), win(301, 200, 19)];
  assert.deepEqual(names(familyOf(table, ROOT, seen, SELF, undefined, { held: [200] }).members), [ROOT, 300]);
});

test('the worker itself and process 1 are never members', () => {
  assert.deepEqual(ids([proc(1, ROOT, 1, 50), proc(SELF, ROOT, SELF, 51), PROGRAM]), [100]);
});

test('the three tables are read: ps, /proc and the Windows query; a process that has ended is left out', () => {
  const ps = '  200   100   200 S    Wed Dec 23 10:00:00 2026\n  201   200   200 Z    Wed Dec 23 10:00:01 2026\n';
  assert.deepEqual(readPs(ps), [proc(200, 100, 200, Date.parse('2026-12-23T10:00:00Z'))]);
  const stat = `200 (a (b) c) S 100 200 200 ${'0 '.repeat(15)}777 0`;
  assert.deepEqual(readStat(200, stat), proc(200, 100, 200, 777));
  assert.equal(readStat(201, stat.replace(') S ', ') Z ')), null);
  assert.deepEqual(readCim('200 100 133000000000000000\r\n\r\n'), [{ pid: 200, ppid: 100, started: 133000000000000000 }]);
});

test('Windows: a process is read with the name of its program, which may hold spaces, and is called by it', () => {
  const read = readCim('held 200\r\n200 100 133000000000000000 My 2 App.exe\r\n201 100 133000000000000000 \r\n202 x 133 a.exe\r\ndone\r\n');
  assert.deepEqual(read, [
    { pid: 200, ppid: 100, started: 133000000000000000, name: 'My 2 App.exe' },
    { pid: 201, ppid: 100, started: 133000000000000000 },
  ]);
  assert.deepEqual(read.map(titleOf), ['My 2 App (process 200)', 'process 201']);
});

test('Windows: what an unsure process started is unsure too, unless it is a member, the worker or older than its parent', () => {
  const unsure = win(300, 200, 90);
  const table = [win(SELF, 300, 95), unsure, win(301, 300, 91), win(302, 301, 92), win(303, 300, 93), win(304, 300, 80), win(305, SELF, 96), win(400, 1, 97)];
  assert.deepEqual(names(withStarted(table, [unsure], new Set([303]), SELF)), [300, 301, 302]);
  assert.deepEqual(names(withStarted(table, [], new Set(), SELF)), [], 'companion: with none unsure there is nothing');
});

test('Windows: what an unsure process that has gone had started is still found, until its id is another\'s', () => {
  const unsure = win(300, 200, 90);
  const child = win(301, 300, 99);
  assert.deepEqual(names(withStarted([child], [unsure], new Set(), SELF)), [300, 301]);
  assert.deepEqual(names(withStarted([win(300, 1, 98), child], [unsure], new Set(), SELF)), []);
});
