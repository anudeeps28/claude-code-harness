// Long-running and one-off programs: argument arrays only, never a shell. With lib/git.ts, the only file that starts any.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from './child-env.js';
import { boundOf, cimOf, CLOCK_STEP_MS, familyOf, isLater, msOfCim, readCim, readPs, readStat, startedUnder, statStarted, titleOf, withStarted } from './process-family.js';
import type { Proc, Seen } from './process-family.js';
import { CIM_TABLE, IN_UTF8, killScript, readKilled, saidOf } from './windows-kill.js';
import type { Killed, Target } from './windows-kill.js';

export type Child = ReturnType<typeof spawn>;

export interface ScriptResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Where {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

const WINDOWS = process.platform === 'win32';
const TERM_WAIT_MS = 5000;
const KILL_WAIT_MS = 2000;
// Each look at the table starts PowerShell there.
const WINDOWS_KILL_WAIT_MS = 5000;
const LOOK_MS = WINDOWS ? 10000 : 2000;
const POLL_MS = 50;
const OUTPUT_CAP = 1024 * 1024;
const TOOL_TIMEOUT_MS = 10000;
const NOT_STARTED = 127;

// Outside Windows the program leads its own process group, so its whole tree can be ended at once. On Windows a
// detached program would open a console window, so there its processes are found in the process table alone.
export function startProcess(program: string, args: readonly string[], where: Where): Child {
  return spawn(program, [...args], { ...where, env: where.env ?? childEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true });
}

// A program that runs others is started as the leader of a group, with its input closed at once.
function startTree(program: string, args: readonly string[], where: Where): Child {
  const child = startProcess(program, args, where);
  child.stdin?.on('error', () => undefined).end();
  return child;
}

export interface Exit {
  // Whether the program is known to have exited: its id may then be another process's.
  readonly exited: () => boolean;
  // The last moment, in ms, at which it had its id, to within a step of the clock; absent or undefined when that is not
  // known.
  readonly until?: () => number | undefined;
}

// What is known of a program whose tree is to be ended.
export interface Spawned extends Exit {
  // As `familyOf`'s `from`.
  readonly since?: number | undefined;
  // When it started, as the process table gives it.
  readonly started?: number | undefined;
}

// Of a child of this process, asked as it is spawned: until `exited` is true, its id is still its own.
export function exitOf(child: Child): Exit {
  let until: number | undefined;
  // Told before Node lets go of the process, so before Windows can give its id away. The clock start times are taken
  // from may be a step ahead of this one, and what the program started last is not to be missed.
  child.once('exit', () => (until = Date.now() + CLOCK_STEP_MS));
  return { exited: () => child.exitCode !== null || child.signalCode !== null, until: () => until };
}

// The programs started with `tree` that have not ended.
let trees: ReadonlyMap<number, Spawned> = new Map();

// The earliest the program `pid`, spawned just now, can have started, in the unit of the system's process table;
// undefined when that cannot be told. `before`: the clock, in ms, as it stood just before the spawn. To be asked at
// once: on Linux the answer is read from the program itself, which is there, ended or not, until Node has collected it.
function startedSince(pid: number, before: number, windows: boolean = WINDOWS): number | undefined {
  if (windows || process.platform !== 'linux') return boundOf(windows ? 'cim' : 'ps', before);
  try {
    return statStarted(fs.readFileSync(path.join('/proc', String(pid), 'stat'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function endAndSay(pid: number): Promise<void> {
  try {
    const { why } = await endTree(pid, trees.get(pid));
    if (why !== null) console.warn(why);
  } catch (error) {
    console.warn(`process ${pid} could not be ended: ${(error as Error).message}`);
  }
}

// Ends every program that runScript has on with `tree`: they lead groups of their own, which nothing else ends.
export async function endTrees(): Promise<void> {
  await Promise.all([...trees.keys()].map(endAndSay));
}

// Runs a program to its end with no input. A failure is a non-zero code, never an exception. With `tree`, a timeout
// or endTrees ends everything the program started too.
export function runScript(
  program: string,
  args: readonly string[],
  options: Where & {
    readonly timeoutMs: number;
    readonly tree?: boolean;
    // Takes the output as it comes, whatever its size; `stdout` is then ''.
    readonly onOutput?: (chunk: string) => void;
  },
): Promise<ScriptResult> {
  const { timeoutMs, tree = false, onOutput, ...where } = options;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let late = false;
    const before = Date.now();
    const child = tree
      ? startTree(program, args, where)
      : spawn(program, [...args], { ...where, env: where.env ?? childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const own = tree ? child.pid : undefined;
    if (own !== undefined) trees = new Map([...trees, [own, { since: startedSince(own, before), ...exitOf(child) }]]);
    const kill = (): void => {
      late = true;
      if (own === undefined) return void child.kill('SIGKILL');
      void endAndSay(own);
    };
    const timer = setTimeout(kill, timeoutMs);
    const done = (code: number) => {
      clearTimeout(timer);
      if (own !== undefined) trees = new Map([...trees].filter(([pid]) => pid !== own));
      resolve({ code, stdout, stderr });
    };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (onOutput !== undefined) return onOutput(chunk);
      stdout = (stdout + chunk).slice(0, OUTPUT_CAP);
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(0, OUTPUT_CAP)));
    child.on('error', (error) => {
      stderr = error.message;
      done(NOT_STARTED);
    });
    // A script that was cut off is a failure even when its shell still ended with 0.
    child.on('close', (code) => done(late ? code || NOT_STARTED : (code ?? NOT_STARTED)));
  });
}

function system32(...parts: readonly string[]): string {
  return path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', ...parts);
}

// False once no process of the group `pid` leads is left that can be signalled.
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A negative id names the process group of that leader.
function signalIt(id: number, signal: NodeJS.Signals): void {
  try {
    process.kill(id, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms));

// Whether there is a process with this id.
export function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Whether the system refuses this user the process: then it is another user's. Windows also refuses for other reasons,
// so there it says nothing.
export function refused(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return !WINDOWS && (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Whether processes of the group `pid` led are still there. Windows has no such group, so it says no.
export function groupLeft(pid: number): boolean {
  return !WINDOWS && Number.isInteger(pid) && pid > 1 && groupAlive(pid);
}

// Whether a process of the group `pid` led is in the process table: also one of another user, which `groupLeft` misses.
// The table says it, as a Mac refuses a signal to a group whose processes have all ended as well. One that cannot be
// read counts as a yes, unless the system says that there is no such group.
export async function groupInTable(pid: number, table: () => Promise<readonly Proc[] | null> = processTable): Promise<boolean> {
  if (WINDOWS || !signalable(pid) || noGroup(pid)) return false;
  return (await table())?.some((p) => p.pgid === pid) ?? true;
}

function noGroup(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// Which start of the computer this is: another one after each restart, whatever the clock says. undefined on Windows,
// which does not name it, and when it cannot be read.
export async function bootId(): Promise<string | undefined> {
  if (process.platform === 'darwin') {
    const run = await runScript('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { timeoutMs: TOOL_TIMEOUT_MS });
    return run.code === 0 ? run.stdout.trim() || undefined : undefined;
  }
  if (process.platform !== 'linux') return undefined;
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

const POWERSHELL = (): string => system32('WindowsPowerShell', 'v1.0', 'powershell.exe');

function procTable(): readonly Proc[] {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => {
    try {
      return readStat(Number(name), fs.readFileSync(path.join('/proc', name, 'stat'), 'utf8')) ?? [];
    } catch {
      // It has gone since the folder was listed.
      return [];
    }
  });
}

async function queriedTable(): Promise<readonly Proc[]> {
  const run = WINDOWS
    ? await runScript(POWERSHELL(), ['-NoProfile', '-NonInteractive', '-Command', `${IN_UTF8}\n${CIM_TABLE}`], { timeoutMs: TOOL_TIMEOUT_MS })
    : await runScript('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,state=,lstart='], { timeoutMs: TOOL_TIMEOUT_MS, env: { ...childEnv(), LC_ALL: 'C', TZ: 'UTC' } });
  if (run.code !== 0) return [];
  return WINDOWS ? readCim(run.stdout) : readPs(run.stdout);
}

// null when the process table could not be read: a table that holds nothing was not read, as this process is in it.
async function processTable(): Promise<readonly Proc[] | null> {
  try {
    const table = process.platform === 'linux' ? procTable() : await queriedTable();
    return table.length === 0 ? null : table;
  } catch (error) {
    console.warn(`the process table cannot be read: ${(error as Error).message}`);
    return null;
  }
}

export async function taskkill(targets: readonly Target[]): Promise<ScriptResult & Killed> {
  const script = killScript(targets, system32('taskkill.exe'));
  // It reads the table twice.
  const run = await runScript(POWERSHELL(), ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 2 * TOOL_TIMEOUT_MS });
  return { ...run, stderr: saidOf(run), ...readKilled(run.stdout) };
}

// For a child of this process that has not exited, so that its id is its own, while the table cannot be read.
const killChild = (pid: number): Promise<ScriptResult> => runScript(system32('taskkill.exe'), ['/F', '/pid', String(pid)], { timeoutMs: TOOL_TIMEOUT_MS });

// What the system is asked and told to end a tree; a test gives its own.
export interface System {
  readonly windows: boolean;
  // null when it could not be read.
  table(): Promise<readonly Proc[] | null>;
  // A negative id names the process group of that leader.
  signal(id: number, signal: NodeJS.Signals): void;
  // Windows: ends each of these that still is the process asked for.
  taskkill(targets: readonly Target[]): Promise<ScriptResult & Killed>;
  // Windows: ends this child of the worker, by its id alone.
  killChild(pid: number): Promise<ScriptResult>;
  groupLeft(pid: number): boolean;
}

const SYSTEM: System = { windows: WINDOWS, table: processTable, signal: signalIt, taskkill, killChild, groupLeft };

// What is left of one program's processes, looked at again on each call; null when that cannot be told.
interface Watched {
  readonly pid: number;
  readonly system: System;
  look(): Promise<readonly Proc[] | null>;
  // As `look`, on the table read after a kill that kept the ids `held` from any other process.
  after(killed: Killed): Promise<readonly Proc[] | null>;
  exited(): boolean;
  // Whether something is left in the program's own group, even if the table does not show it.
  groupLeft(): boolean;
  // Processes still there that a member, or a later process with its id, had started, and what those have started.
  unsure(): readonly Proc[];
}

function watched(pid: number, { since, started, exited, until }: Spawned, system: System): Watched {
  let seen: Seen = new Map(started === undefined ? [] : [[pid, started]]);
  let last: Promise<unknown> = Promise.resolve();
  let unsure: readonly Proc[] = [];
  // Those, and the ones of them that have gone.
  let maybe: readonly Proc[] = [];
  // Whether the id of the program's group is free for another one.
  let groupFree = false;
  const remember = (start: number): void => {
    seen = new Map([...seen, [pid, start]]);
  };
  const take = (table: readonly Proc[], over: boolean, held: readonly number[] = []): readonly Proc[] => {
    // Once the program has exited, a process that has its id is another one.
    if (over && !seen.has(pid)) remember(since ?? Number.POSITIVE_INFINITY);
    const at = until?.();
    const known = { held, until: over ? (at === undefined ? Number.NEGATIVE_INFINITY : cimOf(at)) : undefined };
    const family = familyOf(table, pid, seen, process.pid, since, known);
    seen = family.seen;
    const ours = new Set(family.members.map((p) => p.pid));
    maybe = withStarted(table, [...maybe, ...family.unsure], ours);
    unsure = maybe.filter((u) => table.some((p) => p.pid === u.pid));
    // None in that group shows that its id can be given away; one that is not ours that it was, when it is known when
    // the program started.
    const inGroup = family.members.some((p) => p.pid === pid || p.pgid === pid);
    const given = Number.isFinite(seen.get(pid)) && table.some((p) => p.pgid === pid);
    if (over && !system.windows && !inGroup && (given || !system.groupLeft(pid))) {
      groupFree = true;
      remember(Number.POSITIVE_INFINITY);
    }
    return family.members;
  };
  const read = async (): Promise<readonly Proc[] | null> => {
    // Asked before the read: a program that exits during it may still be in the table, and is then the program itself.
    const over = exited();
    const table = await system.table();
    return table === null ? null : take(table, over);
  };
  // One after another, so that an older look never replaces what a newer one saw.
  const next = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work);
    last = mine;
    return mine;
  };
  return {
    pid,
    system,
    exited,
    look: () => next(read),
    after: ({ held, table }) => next(async () => (table === null ? null : take(table, exited(), held))),
    groupLeft: () => !groupFree && system.groupLeft(pid),
    unsure: () => unsure,
  };
}

// A group is signalled as one, so that what was started since the look is reached too: the program's own, and each one
// a member leads. Any other member is signalled by itself. With no table, only the program's own id is there to go by,
// and that is its own only while it has not exited.
function signalFamily({ pid, system, exited }: Watched, members: readonly Proc[] | null, signal: NodeJS.Signals): void {
  if (members === null) return exited() ? undefined : system.signal(-pid, signal);
  const leaders = new Set([pid, ...members.map((p) => p.pid)]);
  const groups = new Set(members.flatMap((p) => (p.pgid !== undefined && p.pgid > 1 && leaders.has(p.pgid) ? [p.pgid] : [])));
  for (const group of groups) system.signal(-group, signal);
  for (const member of members) if (member.pgid === undefined || !groups.has(member.pgid)) system.signal(member.pid, signal);
}

// Waits until nothing of the program is left, signalling what turns up meanwhile. Returns what is still there.
async function leftAfter(tree: Watched, signal: NodeJS.Signals | null, waitMs: number): Promise<readonly Proc[] | null> {
  const until = Date.now() + waitMs;
  let known: ReadonlySet<number> = new Set();
  for (;;) {
    const members = await tree.look();
    if (members !== null && members.length === 0 && !tree.groupLeft()) return members;
    if (Date.now() >= until) return members ?? null;
    // Only what is new, so that one that is on its way out is not asked twice.
    const fresh = (members ?? []).filter((p) => !known.has(p.pid));
    if (signal !== null && known.size > 0 && fresh.length > 0) signalFamily(tree, fresh, signal);
    known = new Set([...known, ...(members ?? []).map((p) => p.pid)]);
    await sleep(POLL_MS);
  }
}

const nothing = (tree: Watched, left: readonly Proc[] | null): boolean =>
  left !== null && left.length === 0 && !tree.groupLeft();

function whyLeft(pid: number, left: readonly Proc[] | null, after: string): string {
  if (left === null) return `the process table could not be read, so it is not known that process ${pid} and its children are gone`;
  return `processes of ${pid} are still there after ${after}: ${left.map((p) => p.pid).join(', ') || `group ${pid}`}`;
}

// Each process is ended by its id and its start. Each round ends what the ones before it had started since the look:
// there is always one after the first, however long that took, as nothing else ends those.
async function endOnWindows(tree: Watched, members: readonly Proc[] | null): Promise<string | null> {
  const { pid, system } = tree;
  const until = Date.now() + WINDOWS_KILL_WAIT_MS;
  let runs: readonly ScriptResult[] = members === null ? [await system.killChild(pid)] : [];
  let tried: readonly Proc[] = [];
  let targets = members ?? [];
  while (targets.length > 0) {
    const killed = await system.taskkill(targets);
    runs = [...runs, killed];
    tried = [...tried, ...targets];
    const left = (await tree.after(killed)) ?? [];
    targets = runs.length === 1 || Date.now() < until ? left.filter((p) => !tried.some((t) => t.pid === p.pid && t.started === p.started)) : [];
  }
  if (runs.length === 0) return null;
  const left = await leftAfter(tree, null, WINDOWS_KILL_WAIT_MS);
  // taskkill also fails for a process that has already gone, which is no failure here.
  return nothing(tree, left) ? null : whyLeft(pid, left, `taskkill${saidBy(runs)}`);
}

// How the rounds of a kill ended, for a person: nothing when all went well.
function saidBy(runs: readonly ScriptResult[]): string {
  const said = runs.flatMap(({ code, stderr }) => [...(code === 0 ? [] : [`exit code ${code}`]), ...(stderr.trim() === '' ? [] : [stderr.trim()])]);
  return said.length === 0 ? '' : ` (${said.join('; ')})`;
}

// How the ending of a tree went.
export interface Ended {
  // Why a process of it is still there; null when none is.
  readonly why: string | null;
  // Windows: what may be the tree's or somebody else's and was left on, by name and id. No failure.
  readonly leftOn: readonly string[];
}

const NOTHING_THERE: Ended = { why: null, leftOn: [] };

// Names what is left on, so that a person can look.
function named(pid: number, unsure: readonly Proc[]): readonly string[] {
  const leftOn = unsure.map(titleOf);
  if (leftOn.length > 0) console.warn(`${leftOn.join(', ')} may have been started by the run of process ${pid} or by another program, so it is left on`);
  return leftOn;
}

async function endWatched(tree: Watched): Promise<Ended> {
  const why = await endAll(tree);
  return { why, leftOn: why === null ? named(tree.pid, tree.unsure()) : [] };
}

// Windows: what may have been started by the program that had the id `pid`, was on at `by` (ms) and has ended. It is
// left on. Elsewhere nothing is unsure.
export async function leftBy(pid: number, by: number, system: System = SYSTEM): Promise<readonly string[]> {
  if (!system.windows || !signalable(pid)) return [];
  // The computer has started since, so nothing of it is left. After a change of the clock this may be wrong, which only
  // loses a note.
  if (isLater(Date.now() - os.uptime() * 1000, by)) return [];
  const table = await system.table();
  if (table === null) console.warn(`the process table could not be read, so it is not known what process ${pid} has left on`);
  return named(pid, startedUnder(table ?? [], pid, by));
}

// Every process there is now, worded as in `Ended.leftOn`; null when the process table could not be read.
export async function titlesNow(): Promise<ReadonlySet<string> | null> {
  const table = await processTable();
  return table === null ? null : new Set(table.map(titleOf));
}

async function endAll(tree: Watched): Promise<string | null> {
  // Everything is found before the first signal: once a parent has gone, its children cannot be traced to it.
  const members = await tree.look();
  // Nothing can be signalled then: whoever asked looks again.
  if (members === null && tree.exited()) return whyLeft(tree.pid, null, '');
  if (tree.system.windows) return endOnWindows(tree, members);
  signalFamily(tree, members, 'SIGTERM');
  if (nothing(tree, await leftAfter(tree, 'SIGTERM', TERM_WAIT_MS))) return null;
  signalFamily(tree, await tree.look(), 'SIGKILL');
  const left = await leftAfter(tree, 'SIGKILL', KILL_WAIT_MS);
  return nothing(tree, left) ? null : whyLeft(tree.pid, left, 'SIGKILL');
}

const signalable = (pid: number): boolean => Number.isInteger(pid) && pid > 1;

// Ends the program `pid` and everything it started; says why when it could not. `pid` must be one startProcess gave.
// `of`: what the caller knows of it.
export async function endTree(pid: number, of: Spawned = { exited: () => false }, system: System = SYSTEM): Promise<Ended> {
  return signalable(pid) ? endWatched(watched(pid, of, system)) : NOTHING_THERE;
}

// A program whose processes are remembered while it is on, as those in groups of their own cannot be traced to it
// once it has gone.
export interface Tree {
  // As endTree.
  end(): Promise<Ended>;
}

// `pid` must be of a program spawned just now. `exit`: as `exitOf` gives it. `before`: the clock, in ms, as it stood
// just before the spawn.
export function trackTree(pid: number, exit: Exit, before: number, system: System = SYSTEM): Tree {
  const { exited } = exit;
  const tree = watched(pid, { since: startedSince(pid, before, system.windows), ...exit }, system);
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async (): Promise<void> => {
    await tree.look();
    if (!over && !exited()) timer = setTimeout(() => void tick(), LOOK_MS).unref();
  };
  void tick();
  return {
    end: () => {
      over = true;
      clearTimeout(timer);
      return signalable(pid) ? endWatched(tree) : Promise.resolve(NOTHING_THERE);
    },
  };
}

// What the system says about a process.
export type Reading =
  | { readonly state: 'read'; readonly line: string }
  // There is no such process.
  | { readonly state: 'gone' }
  // There is one, or may be, and it could not be read.
  | { readonly state: 'unread' };

// When a process started: `line` as the system words it, `started` as the process table gives it, and `at` in ms where
// that can be told.
export type Start = Reading & { readonly started?: number; readonly at?: number };

const GONE: Reading = { state: 'gone' };
const lineOf = (text: string): Reading => (text.trim() === '' ? GONE : { state: 'read', line: text.trim() });
const unreadOrGone = (pid: number): Reading => (exists(pid) ? { state: 'unread' } : GONE);
// Process 1 is read like any other (a worker in a container can be it); only endTree refuses to signal it.
const noProcess = (pid: number): boolean => !Number.isInteger(pid) || pid < 1 || !exists(pid);

// `pid` is a whole number, so nothing but digits reaches the query.
const cimQuery = (pid: number, property: string): readonly [string, readonly string[]] => [
  POWERSHELL(),
  ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').${property}`],
];

async function query(pid: number, [program, args]: readonly [string, readonly string[]], env?: NodeJS.ProcessEnv): Promise<Reading> {
  const run = await runScript(program, args, { timeoutMs: TOOL_TIMEOUT_MS, ...(env === undefined ? {} : { env }) });
  return run.code === 0 && run.stdout.trim() !== '' ? lineOf(run.stdout) : unreadOrGone(pid);
}

function procFile(pid: number, name: string, read: (text: string) => Start): Start {
  try {
    return read(fs.readFileSync(path.join('/proc', String(pid), name), 'utf8'));
  } catch {
    return unreadOrGone(pid);
  }
}

export async function commandLineOf(pid: number): Promise<Reading> {
  if (noProcess(pid)) return GONE;
  // Empty for a process that has ended and not been collected yet.
  if (process.platform === 'linux') return procFile(pid, 'cmdline', (text) => lineOf(text.split('\0').join(' ')));
  return query(pid, WINDOWS ? cimQuery(pid, 'CommandLine') : ['/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)]]);
}

// The state and the start time in /proc/<pid>/stat. The fields follow the program's name, which is in brackets.
function statStart(text: string): Start {
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const started = statStarted(text);
  return fields[0] === 'Z' || started === undefined ? GONE : { ...lineOf(String(started)), started };
}

// When the process `pid` started, as the system reports it: with the id, it names one process and no later one.
export async function startOf(pid: number): Promise<Start> {
  if (noProcess(pid)) return GONE;
  if (process.platform === 'linux') return procFile(pid, 'stat', statStart);
  if (WINDOWS) {
    const created = await query(pid, cimQuery(pid, 'CreationDate.ToFileTimeUtc()'));
    return created.state === 'read' ? { ...created, started: Number(created.line), at: msOfCim(Number(created.line)) } : created;
  }
  // The same words in every worker, whatever its language and time zone.
  const found = await query(pid, ['/bin/ps', ['-o', 'state=,lstart=', '-p', String(pid)]], { ...childEnv(), LC_ALL: 'C', TZ: 'UTC' });
  if (found.state !== 'read') return found;
  const [state = '', ...started] = found.line.split(/\s+/);
  if (state.startsWith('Z')) return GONE;
  const at = Date.parse(`${started.join(' ')} UTC`);
  return { ...lineOf(started.join(' ')), started: at, at };
}
