// Shared helpers for the worker tests (not a test file itself).
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashProgram } from '../lib/harness-scripts.js';
import { makeStub } from './stub.js';
import type { Stub } from './stub.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Compiled to worker/dist/__tests__, so the worker folder is two up and the repo root three.
export const workerDir = path.resolve(here, '..', '..');
export const repoRoot = path.resolve(workerDir, '..');
const mainFile = path.join(workerDir, 'dist', 'lib', 'main.js');
const START_LINE = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/;
const START_TIMEOUT_MS = 15000;

interface SpawnOptions {
  readonly home: string;
  // A value of null removes the variable from the child's environment.
  readonly env?: Readonly<Record<string, string | null>>;
  // false leaves <home> without a settings.json; by default one naming the stand-in claude is written when absent.
  readonly settings?: false;
  // The entry file as it is typed after `node`, relative to the worker folder; the built main.js by default.
  readonly entry?: string;
}

export interface Worker {
  readonly url: string;
  readonly port: number;
  readonly home: string;
  readonly pid: number;
  // Everything the worker has written to its stdout and stderr so far.
  output(): { readonly stdout: string; readonly stderr: string };
  stop(): Promise<void>;
  // Ends the worker with no chance to clean up, as a crash does.
  crash(): Promise<void>;
}

let shared: Stub | undefined;

// The stand-in every test worker gets unless it brings its own: no test can reach a real claude (AC13).
export function defaultStub(): Stub {
  if (shared === undefined) {
    const stub = makeStub();
    process.once('exit', () => stub.dispose());
    shared = stub;
  }
  return shared;
}

const CLAUDE_NAMES = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude'] : ['claude'];
const GIT_NAME = process.platform === 'win32' ? 'git.exe' : 'git';

let safePath: string | undefined;

// PATH without any folder that holds a `claude`; git is linked back in when its folder had to go.
export function pathWithoutClaude(): string {
  if (safePath !== undefined) return safePath;
  const all = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter((entry) => entry !== '');
  const has = (entry: string, name: string) => fs.existsSync(path.join(entry, name));
  const kept = all.filter((entry) => !CLAUDE_NAMES.some((name) => has(entry, name)));
  const gitFolder = all.find((entry) => has(entry, GIT_NAME));
  if (gitFolder !== undefined && !kept.some((entry) => has(entry, GIT_NAME)) && process.platform !== 'win32') {
    const links = tempDir('worker-path-');
    fs.symlinkSync(path.join(gitFolder, GIT_NAME), path.join(links, GIT_NAME));
    process.once('exit', () => fs.rmSync(links, { recursive: true, force: true }));
    kept.unshift(links);
  }
  safePath = kept.join(path.delimiter);
  return safePath;
}

const tokens = new Map<number, string>();

// The token of the worker on `port`, when its home holds one.
export function tokenFor(port: number): string | undefined {
  return tokens.get(port);
}

export function useToken(port: number, home: string): void {
  try {
    tokens.set(port, fs.readFileSync(path.join(home, 'token'), 'utf8').trim());
  } catch {
    tokens.delete(port);
  }
}

function writeDefaultSettings(home: string): void {
  const file = path.join(home, 'settings.json');
  if (fs.existsSync(file)) return;
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ claudePath: defaultStub().path }));
}

interface Exited {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function childEnv(options: SpawnOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: options.home, HARNESS_WORKER_PORT: '0' };
  // What the person running the tests has set must not decide what a test sees.
  delete env.ANTHROPIC_API_KEY;
  delete env.SAFETY_ALLOW_GIT_COMMIT_PUSH;
  delete env.HARNESS_UNLISTED_COMMANDS_ACCEPTED;
  delete env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS;
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = pathWithoutClaude();
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  return env;
}

// The built worker's file and environment, for a test that holds the process itself: its standard input, or what is
// loaded into it. It gets the stand-in claude too.
export function workerCommand(options: SpawnOptions): { readonly file: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv } {
  if (options.settings !== false) writeDefaultSettings(options.home);
  return { file: options.entry ?? mainFile, cwd: workerDir, env: childEnv(options) };
}

// Spawns the real built entry file and settles when it prints the start line or exits.
function launch(options: SpawnOptions): Promise<{ worker?: Worker; exited?: Exited }> {
  const { file, cwd, env } = workerCommand(options);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const exitPromise = new Promise<void>((done) => child.once('close', () => done()));
    const finish = (value: { worker?: Worker; exited?: Exited }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ exited: { code: null, stdout, stderr: `${stderr}\n(no start line within ${START_TIMEOUT_MS} ms)` } });
    }, START_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      const match = START_LINE.exec(stdout);
      if (match) {
        const port = Number(match[1]);
        useToken(port, options.home);
        finish({
          worker: {
            url: `http://127.0.0.1:${port}`,
            port,
            home: options.home,
            pid: child.pid as number,
            output: () => ({ stdout, stderr }),
            stop: async () => {
              child.kill();
              await exitPromise;
            },
            crash: async () => {
              child.kill('SIGKILL');
              // Not 'close': a process the worker left behind may still hold its stderr open.
              if (child.exitCode === null && child.signalCode === null) await new Promise((done) => child.once('exit', done));
            },
          },
        });
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once('close', (code) => finish({ exited: { code, stdout, stderr } }));
  });
}

// The worker must start; a worker that exits or prints no start line is an assertion failure.
export async function spawnWorker(options: SpawnOptions): Promise<Worker> {
  const result = await launch(options);
  assert.ok(
    result.worker,
    `the worker did not print its start line (exit code ${result.exited?.code}); stderr: ${result.exited?.stderr.trim()}`,
  );
  return result.worker;
}

// For the case where the worker must refuse to start: returns how it exited.
export async function spawnWorkerExpectExit(options: SpawnOptions): Promise<Exited> {
  const result = await launch(options);
  if (result.worker) {
    await result.worker.stop();
    assert.fail('the worker started, but it was expected to exit');
  }
  assert.ok(result.exited, 'no exit information');
  return result.exited;
}

export interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly text: string;
  readonly json: unknown;
}

export function request(
  port: number,
  method: string,
  urlPath: string,
  // `token`: null sends none, a string sends that one; by default the token of this port's worker is sent.
  options: { headers?: Record<string, string>; body?: string; token?: string | null } = {},
): Promise<Reply> {
  const token = options.token === undefined ? tokenFor(port) : options.token;
  const headers = { ...(token === null || token === undefined ? {} : { authorization: `Bearer ${token}` }), ...options.headers };
  return new Promise((resolve, reject) => {
    const req = http.request(
      // A new connection each time: a kept one may be closed by the worker just as it is used again (ECONNRESET).
      { host: '127.0.0.1', port, method, path: urlPath, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

export function postJson(port: number, urlPath: string, body: unknown): Promise<Reply> {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return request(port, 'POST', urlPath, {
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) },
    body: text,
  });
}

// Puts a file in place whole, as the scripts do: a running worker never reads it empty or half-written. Windows
// refuses the rename while the file is being read, so it is tried again for a moment.
export function writeWhole(file: string, text: string): void {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, text);
  for (let tries = 1; ; tries += 1) {
    try {
      fs.renameSync(temp, file);
      return;
    } catch (error) {
      if (tries >= 20) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * tries);
    }
  }
}

export function tempDir(prefix = 'worker-test-'): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function tempHome(): string {
  return path.join(tempDir('worker-home-'), 'harness-home');
}

export function makeFolder(parent: string, name: string): string {
  const folder = path.join(parent, name);
  fs.mkdirSync(folder, { recursive: true });
  return fs.realpathSync.native(folder);
}

// A real git repo with one committed feature folder, so `git status` has a clean state to be compared with.
export function tempGitProject(name = 'proj'): string {
  const folder = makeFolder(tempDir('worker-proj-'), name);
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...NO_AUTO_MAINTENANCE, ...args], { encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(folder, 'tasks', 'features', 'f1'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'tasks', 'features', 'f1', 'feature-state.md'), 'status: planned\n');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'init');
  return folder;
}

export const fixturesDir = path.join(workerDir, '__tests__', 'fixtures', 'board');

// A copy of one board fixture project, so a test can edit it. The folder is named `asName`, which becomes its project id.
// Remove it with cleanup(path.dirname(folder)).
export function copyFixture(name: string, asName: string = name): string {
  const parent = tempDir('worker-board-');
  const target = path.join(parent, asName);
  fs.cpSync(path.join(fixturesDir, name), target, { recursive: true });
  return fs.realpathSync.native(target);
}

// A copy that is removed when the test ends. The fixtures lie inside this repository, where git would answer for them.
export function fixtureCopy(t: { after(done: () => void): void }, name: string): string {
  const folder = copyFixture(name);
  t.after(() => cleanup(path.dirname(folder)));
  return folder;
}

// The moment every git fixture's history is dated, so a test's `now` can be written relative to it.
export const FIXTURE_TIME = '2026-12-10T10:00:00Z';

// Runs a shell script with the bash the worker itself uses: on Windows that is Git's, not whatever `bash` PATH names.
export function runBash(args: readonly string[], cwd?: string): void {
  const bash = bashProgram();
  assert.ok(bash, 'bash was not found');
  execFileSync(bash, [...args], { ...(cwd === undefined ? {} : { cwd }), stdio: 'pipe' });
}

// A fixture repo never starts `git maintenance` or `gc` on its own: on Windows that detached child keeps the repo folder
// locked after the test, and cleanup fails with EBUSY.
export const NO_AUTO_MAINTENANCE = ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false'] as const;

export function git(folder: string, args: readonly string[], dated = true): string {
  const env = { ...process.env };
  if (dated) {
    env.GIT_AUTHOR_DATE = FIXTURE_TIME;
    env.GIT_COMMITTER_DATE = FIXTURE_TIME;
  }
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...NO_AUTO_MAINTENANCE];
  return execFileSync('git', ['-C', folder, ...identity, ...args], { encoding: 'utf8', env }).trim();
}

// The branch and folder a terminal build has: each branch, new from main, checked out in a folder beside the project.
export function ownFolder(project: string, ...branches: readonly string[]): void {
  for (const branch of branches) {
    git(project, ['worktree', 'add', '-q', '-b', branch, path.join(path.dirname(project), `own-${branch.split('/').join('-')}`), 'main']);
  }
}

export interface GitProject {
  readonly folder: string;
  // The tip of the feature branch (the "story commit"), a real commit.
  readonly sha: string;
}

// A real repo on `main` holding `files`' one base commit, plus a feature branch with one more commit.
// With merged = true the branch is merged into main, so its commit is an ancestor of main; otherwise it is not.
export function tempRepoWithBranch(files: Readonly<Record<string, string>>, merged: boolean): GitProject {
  const folder = makeFolder(tempDir('worker-repo-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(folder, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  fs.writeFileSync(path.join(folder, 'base.txt'), 'base\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'base']);
  git(folder, ['checkout', '-q', '-b', 'feature/work']);
  fs.writeFileSync(path.join(folder, 'work.txt'), 'work\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'Story: #s1']);
  const sha = git(folder, ['rev-parse', 'HEAD']);
  git(folder, ['checkout', '-q', 'main']);
  if (merged) git(folder, ['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature/work']);
  return { folder, sha };
}

// A board fixture that needs real commits (in-pr, merged-today, merged-old): its files are copied into a temp repo,
// and the placeholder @SHA@ in each feature-state.md becomes the feature branch's real commit.
export function gitFixtureProject(fixture: string, merged: boolean): GitProject {
  const source = path.join(fixturesDir, fixture);
  const files: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      else files[`${prefix}${entry.name}`] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
    }
  };
  walk(source, '');
  const project = tempRepoWithBranch(files, merged);
  for (const name of Object.keys(files)) {
    if (!name.endsWith('/feature-state.md')) continue;
    const file = path.join(project.folder, ...name.split('/'));
    const text = fs.readFileSync(file, 'utf8').split('@SHA@').join(project.sha);
    fs.writeFileSync(file, text);
    // The branch the state file names holds that commit too, as a real Feature's does.
    const branch = /^feature-branch: (\S+)/m.exec(text)?.[1];
    if (branch !== undefined) git(project.folder, ['branch', '-q', branch, project.sha]);
  }
  return project;
}

export function readProjectsFile(home: string): string | null {
  try {
    return fs.readFileSync(path.join(home, 'projects.json'), 'utf8');
  } catch {
    return null;
  }
}

const RETRYABLE_RM = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

// Node 20/22 fs.rmSync ignores retryDelay in sync mode, burning all retries in <1 ms; sleep between retries on Windows locks.
export function cleanup(...folders: string[]): void {
  for (const folder of folders) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.rmSync(folder, { recursive: true, force: true });
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (!RETRYABLE_RM.has(code) || attempt >= 50) throw err;
        Atomics.wait(sleepBuf, 0, 0, 100);
      }
    }
  }
}
