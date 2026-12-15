// Shared helpers for the worker tests (not a test file itself).
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Compiled to worker/dist/__tests__, so the worker folder is two up and the repo root three.
export const workerDir = path.resolve(here, '..', '..');
export const repoRoot = path.resolve(workerDir, '..');
const mainFile = path.join(workerDir, 'dist', 'lib', 'main.js');
const START_LINE = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/;
const START_TIMEOUT_MS = 15000;

export interface SpawnOptions {
  readonly home: string;
  // A value of null removes the variable from the child's environment.
  readonly env?: Readonly<Record<string, string | null>>;
}

export interface Worker {
  readonly url: string;
  readonly port: number;
  readonly home: string;
  stop(): Promise<void>;
}

export interface Exited {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function childEnv(options: SpawnOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: options.home, HARNESS_WORKER_PORT: '0' };
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  return env;
}

// Spawns the real built entry file and settles when it prints the start line or exits.
function launch(options: SpawnOptions): Promise<{ worker?: Worker; exited?: Exited }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [mainFile], { cwd: workerDir, env: childEnv(options), stdio: ['ignore', 'pipe', 'pipe'] });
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
        finish({
          worker: {
            url: `http://127.0.0.1:${port}`,
            port,
            home: options.home,
            stop: async () => {
              child.kill();
              await exitPromise;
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
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: options.headers },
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
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(folder, 'tasks', 'features', 'f1'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'tasks', 'features', 'f1', 'feature-state.md'), 'status: planned\n');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'init');
  return folder;
}

export function readProjectsFile(home: string): string | null {
  try {
    return fs.readFileSync(path.join(home, 'projects.json'), 'utf8');
  } catch {
    return null;
  }
}

export function cleanup(...folders: string[]): void {
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
