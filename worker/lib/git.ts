// Git for the Feature detail: argument arrays only, never a shell.
import { execFile } from 'node:child_process';

export interface GitRun {
  readonly code: number;
  readonly stdout: string;
  // The output passed the buffer and was cut off.
  readonly overflow?: boolean;
}

interface GitBytes {
  readonly code: number;
  readonly stdout: Buffer;
  readonly overflow: boolean;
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

const GIT_TIMEOUT_MS = 10000;
const GIT_MAX_BUFFER = 5 * 1024 * 1024;
const PATCH_CAP = 1024 * 1024;
const FAILED_CODE = 128;
const MAX_BUFFER_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

// After this long past the callback, a child that has not reported 'close' is given up on, so a caller never hangs.
const EXIT_WAIT_MS = 5000;

// The promise settles only when the child has exited ('close'), so a run cut off by the buffer or the timeout never
// leaves a git process holding the folder after it returns. execFile's own cut-off calls child.kill() and calls back
// at once: on Windows git.exe can be a launcher for the real git, which that leaves running with its working folder
// open (EBUSY on removal), so there the whole process tree is taken down with taskkill.
function runGitBytes(cwd: string, args: readonly string[]): Promise<GitBytes> {
  return new Promise((resolve) => {
    let result: GitBytes | null = null;
    let closed = false;
    const settle = (): void => {
      if (result !== null && closed) resolve(result);
    };
    // fsmonitor is a project-config hook that runs a command; it is switched off for every call.
    const child = execFile('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'buffer', windowsHide: true }, (error, stdout) => {
      if (error === null) result = { code: 0, stdout, overflow: false };
      else {
        const code = (error as { code?: unknown }).code;
        // Output past the buffer is cut off, not an error: the patch is capped anyway.
        if (code === MAX_BUFFER_CODE) result = { code: 0, stdout: stdout ?? Buffer.alloc(0), overflow: true };
        else result = { code: typeof code === 'number' ? code : FAILED_CODE, stdout: Buffer.alloc(0), overflow: false };
        if (process.platform === 'win32' && child.pid !== undefined && !closed) {
          execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
        }
      }
      setTimeout(() => {
        closed = true;
        settle();
      }, EXIT_WAIT_MS).unref();
      settle();
    });
    child.on('close', () => {
      closed = true;
      settle();
    });
  });
}

// Runs `git <args>` in `cwd` with no shell. A failure is a non-zero code, never an exception.
export async function runGit(cwd: string, args: readonly string[]): Promise<GitRun> {
  const run = await runGitBytes(cwd, args);
  return { code: run.code, stdout: run.stdout.toString('utf8'), overflow: run.overflow };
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

const none = (reason: string): BranchChanges => ({ changes: null, reason });

// What `branch` changed since it left `base` (`base...branch`), run in `dir`. The branch is read as
// refs/heads/<branch>, so a tag of the same name cannot stand in for it.
export async function branchChanges(dir: string, base: string, branch: string): Promise<BranchChanges> {
  if (!(await isBranchName(dir, base))) return none(`base "${base}" is not a valid branch name`);
  if (!(await isBranchName(dir, branch))) return none(`branch "${branch}" is not a valid branch name`);
  const ref = `refs/heads/${branch}`;
  const exists = await runGit(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (exists.code !== 0) return none(`branch ${branch} no longer exists`);
  const range = `${base}...${ref}`;
  const numstat = await runGit(dir, ['-c', 'core.quotepath=off', 'diff', '--numstat', '--no-textconv', '--no-renames', '--end-of-options', range, '--']);
  const patch = await runGitBytes(dir, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--end-of-options', range, '--']);
  if (numstat.code !== 0 || patch.code !== 0) return none(`git could not compare ${base} and ${branch}`);
  const truncated = patch.stdout.length > PATCH_CAP || patch.overflow || numstat.overflow === true;
  return {
    changes: { files: parseNumstat(numstat.stdout, numstat.overflow === true), patch: capBytes(patch.stdout, PATCH_CAP), truncated },
  };
}
