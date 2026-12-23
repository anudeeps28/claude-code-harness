// Long-running and one-off programs: argument arrays only, never a shell. With lib/git.ts, the only file that starts any.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './child-env.js';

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

// The programs started with `tree` that have not ended.
let trees: ReadonlySet<number> = new Set();

async function endAndSay(pid: number): Promise<void> {
  try {
    const why = await endTree(pid);
    if (why !== null) console.warn(why);
  } catch (error) {
    console.warn(`process ${pid} could not be ended: ${(error as Error).message}`);
  }
}

// Ends every program that runScript has on with `tree`: they lead groups of their own, which nothing else ends.
export async function endTrees(): Promise<void> {
  await Promise.all([...trees].map(endAndSay));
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
    if (own !== undefined) trees = new Set([...trees, own]);
    const kill = (): void => {
      late = true;
      if (own === undefined) return void child.kill('SIGKILL');
      void endAndSay(own);
    };
    const timer = setTimeout(kill, timeoutMs);
    const done = (code: number) => {
      clearTimeout(timer);
      if (own !== undefined) trees = new Set([...trees].filter((pid) => pid !== own));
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

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

async function groupGone(pid: number, waitMs: number): Promise<boolean> {
  const until = Date.now() + waitMs;
  while (groupAlive(pid)) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

// Whether there is a process with this id.
export function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function taskkill(pid: number): Promise<string | null> {
  const run = await runScript(system32('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { timeoutMs: TOOL_TIMEOUT_MS });
  // It also fails for a process that has already gone, which is no failure here.
  return run.code === 0 || !exists(pid) ? null : `taskkill exited with code ${run.code}: ${run.stderr.trim()}`;
}

// Ends the program `pid` and its child processes; says why when it could not. `pid` must be one startProcess gave.
export async function endTree(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (WINDOWS) return taskkill(pid);
  signalGroup(pid, 'SIGTERM');
  if (await groupGone(pid, TERM_WAIT_MS)) return null;
  signalGroup(pid, 'SIGKILL');
  return (await groupGone(pid, KILL_WAIT_MS)) ? null : `processes of group ${pid} are still there after SIGKILL`;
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
  system32('WindowsPowerShell', 'v1.0', 'powershell.exe'),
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
