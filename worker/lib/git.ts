// The worker's one git runner, and the Feature detail's git facts: argument arrays only, never a shell.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from './child-env.js';
import { runScript } from './spawn.js';

export interface GitRun {
  readonly code: number;
  readonly stdout: string;
  // The output passed the buffer and was cut off.
  readonly overflow?: boolean;
  // What git said when it failed.
  readonly stderr?: string;
}

interface GitBytes {
  readonly code: number;
  readonly stdout: Buffer;
  readonly overflow: boolean;
  readonly stderr?: string;
}

export interface BranchFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface BranchChanges {
  readonly changes: { readonly files: readonly BranchFile[]; readonly patch: string; readonly truncated: boolean } | null;
  readonly reason?: string;
}

export interface GitOptions {
  readonly timeoutMs?: number;
  // Added to the child environment.
  readonly env?: Readonly<Record<string, string>>;
}

const GIT_TIMEOUT_MS = 10000;
const GIT_MAX_BUFFER = 5 * 1024 * 1024;
const PATCH_CAP = 1024 * 1024;
const FAILED_CODE = 128;
const MAX_BUFFER_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

// After this long past the callback, a child that has not reported 'close' is given up on, so a caller never hangs.
const EXIT_WAIT_MS = 5000;

// The git that runs is found once, from the absolute entries of PATH only. A bare `git` would be searched for in the
// project folder (the cwd) first on Windows, and through an empty or relative PATH entry on POSIX, so a cloned repo
// holding its own git would run it.
function isRunnable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// On Windows, Git for Windows puts a launcher at <root>/cmd/git.exe or <root>/bin/git.exe that spawns <root>/<arch>/bin/git.exe.
// When execFile cuts off the launcher on maxBuffer or timeout, child.kill() ends the launcher only and leaves
// the real git.exe running with the repo folder open (EBUSY). Running the real binary directly lets child.kill()
// end git itself. Private to lib (tests use it).
export function unwrapGitLauncher(candidate: string): string {
  const dirName = path.basename(path.dirname(candidate)).toLowerCase();
  if (dirName !== 'cmd' && dirName !== 'bin') return candidate;
  const root = path.dirname(path.dirname(candidate));
  const exe = path.basename(candidate);
  for (const arch of ['mingw64', 'clangarm64', 'mingw32']) {
    const real = path.join(root, arch, 'bin', exe);
    if (isRunnable(real)) return real;
  }
  return candidate;
}

// The absolute path of git in `pathValue`, or null. Empty and relative entries are skipped. Private to lib (tests use it).
export function resolveGit(pathValue: string): string | null {
  const found = findOnPath([process.platform === 'win32' ? 'git.exe' : 'git'], pathValue);
  return found !== null && process.platform === 'win32' ? unwrapGitLauncher(found) : found;
}

// The first runnable file of one of `names` in the absolute entries of `pathValue`, or null. Private to lib.
export function findOnPath(names: readonly string[], pathValue: string): string | null {
  for (const raw of pathValue.split(path.delimiter)) {
    const entry = raw.trim().replace(/^"(.*)"$/, '$1');
    if (entry === '' || !path.isAbsolute(entry)) continue;
    const found = names.map((name) => path.join(entry, name)).find(isRunnable);
    if (found !== undefined) return found;
  }
  return null;
}

let gitPath: string | null | undefined;
export function gitExecutable(): string | null {
  if (gitPath === undefined) gitPath = resolveGit(process.env.PATH ?? process.env.Path ?? '');
  return gitPath;
}

// Private to lib: lets a test change PATH and resolve again.
export function resetGitPathCache(): void {
  gitPath = undefined;
}

// The promise settles only when the child has exited ('close'), so a run cut off by the buffer or the timeout is
// over, not still running, when runGit returns. The callback fires first; 'close' follows once the child's output
// is closed. If 'close' has not come EXIT_WAIT_MS after the callback, the run is given up on so a caller never hangs.
function runGitBytes(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitBytes> {
  return new Promise((resolve) => {
    const executable = gitExecutable();
    // No git on PATH is the same failure a missing git gives: a code, never an exception.
    if (executable === null) {
      resolve({ code: FAILED_CODE, stdout: Buffer.alloc(0), overflow: false });
      return;
    }
    let result: GitBytes | null = null;
    let closed = false;
    let fallback: NodeJS.Timeout | null = null;
    const settle = (): void => {
      if (result === null || !closed) return;
      if (fallback !== null) clearTimeout(fallback);
      resolve(result);
    };
    // fsmonitor is a project-config hook that runs a command; it is switched off for every call.
    const child = execFile(executable, ['-C', path.resolve(cwd), '-c', 'core.fsmonitor=false', ...args], { cwd: path.dirname(executable), env: { ...childEnv(), ...options.env }, timeout: options.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => {
      if (error === null) result = { code: 0, stdout, overflow: false };
      else {
        const code = (error as { code?: unknown }).code;
        // Output past the buffer is cut off, not an error: the patch is capped anyway.
        if (code === MAX_BUFFER_CODE) result = { code: 0, stdout: stdout ?? Buffer.alloc(0), overflow: true };
        else result = { code: typeof code === 'number' ? code : FAILED_CODE, stdout: Buffer.alloc(0), overflow: false, stderr: String(stderr) };
      }
      if (!closed) {
        fallback = setTimeout(() => {
          closed = true;
          settle();
        }, EXIT_WAIT_MS);
        fallback.unref();
      }
      settle();
    });
    child.on('close', () => {
      closed = true;
      settle();
    });
  });
}

// Runs `git <args>` in `cwd` with no shell. A failure is a non-zero code, never an exception.
export async function runGit(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<GitRun> {
  const run = await runGitBytes(cwd, args, options);
  const said = run.stderr === undefined ? {} : { stderr: run.stderr };
  return { code: run.code, stdout: run.stdout.toString('utf8'), overflow: run.overflow, ...said };
}

// Far longer than any line that is looked for, unless the caller says otherwise; a longer piece is given as ''.
const PIECE_MAX = 4096;

// Hands over each piece of a text that comes in parts, cut at NUL and newline; `starts` is true for the first piece and
// for each one after a NUL.
function cutter(take: (piece: string, starts: boolean) => void, pieceMax: number): { push(part: string): void; end(): void } {
  let held = '';
  let tooLong = false;
  let starts = true;
  const give = (nextStarts: boolean): void => {
    take(tooLong ? '' : held, starts);
    [held, tooLong, starts] = ['', false, nextStarts];
  };
  return {
    push(part) {
      // The odd entries are the characters the text was cut at.
      part.split(/([\0\n])/).forEach((text, i) => {
        if (i % 2 === 1) return give(text === '\0');
        tooLong = tooLong || held.length + text.length > pieceMax;
        held = tooLong ? '' : held + text;
      });
    },
    end() {
      if (held !== '' || tooLong) give(true);
    },
  };
}

// As runGit, for output of any size: it is not kept but handed to `take` piece by piece; `stdout` is ''.
export async function streamGit(
  cwd: string, args: readonly string[], take: (piece: string, starts: boolean) => void,
  options: GitOptions & { readonly pieceMax?: number } = {},
): Promise<GitRun> {
  const executable = gitExecutable();
  if (executable === null) return { code: FAILED_CODE, stdout: '' };
  const pieces = cutter(take, options.pieceMax ?? PIECE_MAX);
  const run = await runScript(executable, ['-C', path.resolve(cwd), '-c', 'core.fsmonitor=false', ...args], {
    cwd: path.dirname(executable), env: { ...childEnv(), ...options.env }, timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
    onOutput: pieces.push,
  });
  pieces.end();
  return { code: run.code, stdout: '', stderr: run.stderr };
}

// Set once this git has refused `--no-write-fetch-head`, which it knows from 2.29 on: it is not given it again.
let lacksNoFetchHead = false;

// git and ssh must fail rather than ask for a login, in a terminal or in a window.
async function quietEnv(cwd: string): Promise<Readonly<Record<string, string>>> {
  const own =
    process.env['GIT_SSH'] !== undefined ||
    process.env['GIT_SSH_COMMAND'] !== undefined ||
    (await runGit(cwd, ['config', '--get', 'core.sshCommand'])).code === 0;
  return {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    ...(own ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
}

// Fetches `what` from origin, asking nobody for a login, and starts nothing else: no gc, no maintenance, no submodules.
// Nor is the person's FETCH_HEAD written over, where git can leave it. git speaks English here, so that its refusal of
// the option can be told from any other failure, which is not tried again.
export async function quietFetch(cwd: string, what: string, timeoutMs: number): Promise<GitRun> {
  const env = { ...(await quietEnv(cwd)), LC_ALL: 'C' };
  const run = (keep: readonly string[]): Promise<GitRun> => {
    const settings = ['-c', 'core.askPass=', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
    const args = [...settings, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', ...keep, 'origin', what];
    return runGit(cwd, args, { timeoutMs, env });
  };
  if (lacksNoFetchHead) return run([]);
  const first = await run(['--no-write-fetch-head']);
  if (first.code !== 129 || !(first.stderr ?? '').includes('unknown option')) return first;
  lacksNoFetchHead = true;
  return run([]);
}

// A name is a branch when git says so. One that starts with `-` would be read as an option, and `@{` would
// be expanded by git (`@{-1}` is "the previous branch"), so neither is a name.
export async function isBranchName(cwd: string, name: string): Promise<boolean> {
  if (name === '' || name.startsWith('-') || name.includes('@{')) return false;
  return (await runGit(cwd, ['check-ref-format', '--branch', name])).code === 0;
}

// The first `cap` bytes of `bytes`, cut before a UTF-8 character that would be split.
function capBytes(bytes: Buffer, cap: number): string {
  let end = cap;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

// When the output was cut off by the buffer, its last line is partial and is dropped.
function parseNumstat(text: string, cutOff: boolean): readonly BranchFile[] {
  const lines = text.split('\n');
  return (cutOff ? lines.slice(0, -1) : lines).flatMap((line) => {
    const [added, removed, ...rest] = line.split('\t');
    const file = rest.join('\t');
    if (added === undefined || removed === undefined || file === '') return [];
    return [{ path: file, added: Number(added) || 0, removed: Number(removed) || 0 }];
  });
}

// The person's git settings may not change what a diff looks like: the screen finds each file's section by these lines.
const DIFF_SETTINGS = [
  'core.quotepath=off', 'diff.interHunkContext=0', 'diff.context=3', 'diff.orderFile=/dev/null', 'diff.relative=false',
  'diff.suppressBlankEmpty=false', 'diff.algorithm=myers',
].flatMap((setting) => ['-c', setting]);
// Said on the command, these also beat diff.noprefix, diff.mnemonicPrefix and diff.submodule.
const DIFF_SHAPE = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short'];

const none = (reason: string): BranchChanges => ({ changes: null, reason });

// The ref the branch's changes are measured from: `base`, or origin's `base` once the branch holds a merge of
// it (the run merges it in before the PR while the local `base` may stay old, and what came in is not the branch's).
export async function compareBase(dir: string, base: string, branch: string): Promise<string> {
  const origin = `refs/remotes/origin/${base}`;
  const merges = await runGit(dir, ['log', '--first-parent', '--merges', '--format=%P', '--end-of-options', `${base}..refs/heads/${branch}`, '--']);
  if (merges.code !== 0) return base;
  const brought = merges.stdout.split('\n').flatMap((line) => line.split(' ').slice(1));
  for (const parent of brought) {
    if ((await runGit(dir, ['merge-base', '--is-ancestor', parent, origin])).code === 0) return origin;
  }
  return base;
}

// What `branch` changed since it left `base` (`base...branch`), run in `dir`. The branch is read as
// refs/heads/<branch>, so a tag of the same name cannot stand in for it.
export async function branchChanges(dir: string, base: string, branch: string): Promise<BranchChanges> {
  if (!(await isBranchName(dir, base))) return none(`base "${base}" is not a valid branch name`);
  if (!(await isBranchName(dir, branch))) return none(`branch "${branch}" is not a valid branch name`);
  const ref = `refs/heads/${branch}`;
  const exists = await runGit(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (exists.code !== 0) return none(`branch ${branch} no longer exists`);
  const range = `${await compareBase(dir, base, branch)}...${ref}`;
  const diff = (...what: readonly string[]) => [...DIFF_SETTINGS, 'diff', ...what, ...DIFF_SHAPE, '--end-of-options', range, '--'];
  const numstat = await runGit(dir, diff('--numstat'));
  // The same names and the same pairing as the numstat, so every file row finds its own section.
  const patch = await runGitBytes(dir, diff('--patch'));
  if (numstat.code !== 0 || patch.code !== 0) return none(`git could not compare ${base} and ${branch}`);
  const truncated = patch.stdout.length > PATCH_CAP || patch.overflow || numstat.overflow === true;
  return {
    changes: { files: parseNumstat(numstat.stdout, numstat.overflow === true), patch: capBytes(patch.stdout, PATCH_CAP), truncated },
  };
}
