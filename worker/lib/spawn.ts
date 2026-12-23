// Long-running and one-off programs: argument arrays only, never a shell. With lib/git.ts, the only file that starts any.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './child-env.js';
import { boundOf, familyOf, readCim, readPs, readStat, statStarted } from './process-family.js';
import type { Proc, Seen } from './process-family.js';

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
// detached program would open a console window, and taskkill /T walks the tree instead.
export function startProcess(program: string, args: readonly string[], where: Where): Child {
  return spawn(program, [...args], { ...where, env: where.env ?? childEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true });
}

// A program that runs others is started as the leader of a group, with its input closed at once.
function startTree(program: string, args: readonly string[], where: Where): Child {
  const child = startProcess(program, args, where);
  child.stdin?.on('error', () => undefined).end();
  return child;
}

// What is known of a program whose tree is to be ended.
export interface Spawned {
  // As `familyOf`'s `from`.
  readonly since?: number | undefined;
  // Whether it is known to have exited: its id may then be another process's.
  readonly exited: () => boolean;
}

// Of a child of this process: until this is true, its id is still its own.
export const hasExited = (child: Child): boolean => child.exitCode !== null || child.signalCode !== null;

// The programs started with `tree` that have not ended.
let trees: ReadonlyMap<number, Spawned> = new Map();

// The earliest the program `pid`, spawned just now, can have started, in the unit of this system's process table;
// undefined when that cannot be told. To be asked at once: on Linux the answer is read from the program itself, which
// is there, ended or not, until Node has collected it.
function startedSince(pid: number): number | undefined {
  if (process.platform !== 'linux') return boundOf(WINDOWS ? 'cim' : 'ps', Date.now());
  try {
    return statStarted(fs.readFileSync(path.join('/proc', String(pid), 'stat'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function endAndSay(pid: number): Promise<void> {
  try {
    const why = await endTree(pid, trees.get(pid));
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
  options: Where & { readonly timeoutMs: number; readonly tree?: boolean },
): Promise<ScriptResult> {
  const { timeoutMs, tree = false, ...where } = options;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let late = false;
    const child = tree
      ? startTree(program, args, where)
      : spawn(program, [...args], { ...where, env: where.env ?? childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const own = tree ? child.pid : undefined;
    if (own !== undefined) trees = new Map([...trees, [own, { since: startedSince(own), exited: () => hasExited(child) }]]);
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
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (stdout = (stdout + chunk).slice(0, OUTPUT_CAP)));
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

// Whether processes of the group `pid` led are still there. Windows has no such group, so it says no.
export function groupLeft(pid: number): boolean {
  return !WINDOWS && Number.isInteger(pid) && pid > 1 && groupAlive(pid);
}

const POWERSHELL = (): string => system32('WindowsPowerShell', 'v1.0', 'powershell.exe');

// Every process: its id, its parent's and when it was created.
const CIM_TABLE = "Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToFileTimeUtc() }";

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
    ? await runScript(POWERSHELL(), ['-NoProfile', '-NonInteractive', '-Command', CIM_TABLE], { timeoutMs: TOOL_TIMEOUT_MS })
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

const taskkill = (ids: readonly number[]) =>
  runScript(system32('taskkill.exe'), ['/F', '/T', ...ids.flatMap((id) => ['/pid', String(id)])], { timeoutMs: TOOL_TIMEOUT_MS });

// What the system is asked and told to end a tree; a test gives its own.
export interface System {
  readonly windows: boolean;
  // null when it could not be read.
  table(): Promise<readonly Proc[] | null>;
  // A negative id names the process group of that leader.
  signal(id: number, signal: NodeJS.Signals): void;
  // Ends each id and what Windows finds under it.
  taskkill(ids: readonly number[]): Promise<ScriptResult>;
  groupLeft(pid: number): boolean;
}

const SYSTEM: System = { windows: WINDOWS, table: processTable, signal: signalIt, taskkill, groupLeft };

// What is left of one program's processes, looked at again on each call; null when that cannot be told.
interface Watched {
  readonly pid: number;
  readonly system: System;
  look(): Promise<readonly Proc[] | null>;
  exited(): boolean;
}

function watched(pid: number, { since, exited }: Spawned, system: System): Watched {
  let seen: Seen = new Map();
  let last: Promise<unknown> = Promise.resolve();
  // Once the program has exited, a process that has its id is another one.
  const gone = (): void => {
    if (!seen.has(pid)) seen = new Map([...seen, [pid, since ?? Number.POSITIVE_INFINITY]]);
  };
  const read = async (): Promise<readonly Proc[] | null> => {
    // Asked before the read: a program that exits during it may still be in the table, and is then the program itself.
    const over = exited();
    const table = await system.table();
    if (table === null) return null;
    if (over) gone();
    const family = familyOf(table, pid, seen, process.pid, since);
    seen = family.seen;
    return family.members;
  };
  return {
    pid,
    system,
    exited,
    // One after another, so that an older look never replaces what a newer one saw.
    look: () => {
      const next = last.then(read);
      last = next;
      return next;
    },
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
    if (members !== null && members.length === 0 && !tree.system.groupLeft(tree.pid)) return members;
    if (Date.now() >= until) return members ?? null;
    // Only what is new, so that one that is on its way out is not asked twice.
    const fresh = (members ?? []).filter((p) => !known.has(p.pid));
    if (signal !== null && known.size > 0 && fresh.length > 0) signalFamily(tree, fresh, signal);
    known = new Set([...known, ...(members ?? []).map((p) => p.pid)]);
    await sleep(POLL_MS);
  }
}

const nothing = ({ pid, system }: Watched, left: readonly Proc[] | null): boolean =>
  left !== null && left.length === 0 && !system.groupLeft(pid);

function whyLeft(pid: number, left: readonly Proc[] | null, after: string): string {
  if (left === null) return `the process table could not be read, so it is not known that process ${pid} and its children are gone`;
  return `processes of ${pid} are still there after ${after}: ${left.map((p) => p.pid).join(', ') || `group ${pid}`}`;
}

// taskkill /T finds only the children of a parent that is still there, so each process of the table is named too.
async function endOnWindows(tree: Watched, members: readonly Proc[] | null): Promise<string | null> {
  const { pid, system } = tree;
  if (members !== null && members.length === 0) return null;
  const run = await system.taskkill(members === null ? [pid] : members.map((p) => p.pid));
  const left = await leftAfter(tree, null, WINDOWS_KILL_WAIT_MS);
  // taskkill also fails for a process that has already gone, which is no failure here.
  if (nothing(tree, left)) return null;
  return whyLeft(pid, left, run.code === 0 ? 'taskkill' : `taskkill exited with code ${run.code} (${run.stderr.trim()})`);
}

async function endWatched(tree: Watched): Promise<string | null> {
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
export async function endTree(pid: number, of: Spawned = { exited: () => false }, system: System = SYSTEM): Promise<string | null> {
  return signalable(pid) ? endWatched(watched(pid, of, system)) : null;
}

// A program whose processes are remembered while it is on, as those in groups of their own cannot be traced to it
// once it has gone.
export interface Tree {
  // As endTree.
  end(): Promise<string | null>;
}

// `pid` must be of a program spawned just now. `exited`: as `Spawned`'s.
export function trackTree(pid: number, exited: () => boolean, system: System = SYSTEM): Tree {
  const tree = watched(pid, { since: startedSince(pid), exited }, system);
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
      return signalable(pid) ? endWatched(tree) : Promise.resolve(null);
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

function procFile(pid: number, name: string, read: (text: string) => Reading): Reading {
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
function statStart(text: string): Reading {
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return fields[0] === 'Z' ? GONE : lineOf(fields[19] ?? '');
}

// When the process `pid` started, as the system reports it: with the id, it names one process and no later one.
export async function startOf(pid: number): Promise<Reading> {
  if (noProcess(pid)) return GONE;
  if (process.platform === 'linux') return procFile(pid, 'stat', statStart);
  if (WINDOWS) return query(pid, cimQuery(pid, 'CreationDate.ToFileTimeUtc()'));
  // The same words in every worker, whatever its language and time zone.
  const found = await query(pid, ['/bin/ps', ['-o', 'state=,lstart=', '-p', String(pid)]], { ...childEnv(), LC_ALL: 'C', TZ: 'UTC' });
  if (found.state !== 'read') return found;
  const [state = '', ...started] = found.line.split(/\s+/);
  return state.startsWith('Z') ? GONE : lineOf(started.join(' '));
}
