// A per-test copy of the stand-in `claude` (fixtures/stub-claude.mjs) and what it recorded (not a test file).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Compiled to worker/dist/__tests__; the stub and the fixtures stay in worker/__tests__/fixtures.
const sources = path.resolve(here, '..', '..', '__tests__', 'fixtures');

export interface StubConfig {
  readonly version?: string;
  readonly lines?: readonly unknown[];
  readonly tail?: readonly unknown[];
  // Played after `lines`: see `play` in fixtures/stub-claude.mjs.
  readonly script?: readonly unknown[];
  readonly go?: boolean;
  readonly hold?: boolean;
  readonly stayAlive?: boolean;
  readonly grandchild?: boolean;
  // A child of the program that has a child of its own (see `deepPids`).
  readonly deep?: boolean;
  // Each child leads a process group of its own, as the real claude's shell commands do.
  readonly detached?: boolean;
  // The program and its children ignore SIGTERM.
  readonly stubborn?: boolean;
  // Keeps what progress.log held when the program was asked to end (see `atEnd`).
  readonly witness?: boolean;
}

export interface StubRun {
  readonly pid: number;
  readonly ppid: number;
  readonly script: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  // `keyHash` is the sha256 of the ANTHROPIC_API_KEY the program received, or null when it received none.
  readonly env: { readonly safetyAllow: string | null; readonly unlistedAccepted: string | null; readonly sessionStateEvents: string | null; readonly keyHash: string | null };
  readonly grandchildPid: number | null;
  // At the moment the program started: the commit checked out in its working folder, and the other runs still alive.
  readonly head: string | null;
  readonly alive: readonly number[];
}

export interface Stub {
  readonly dir: string;
  readonly path: string;
  runs(): readonly StubRun[];
  // Everything written to that run's stdin so far.
  stdin(pid: number): string;
  // Whether that run's stdin has been closed.
  inputClosed(pid: number): boolean;
  // What that run's claim of its Feature printed (script step {claim: true}); '' until it has claimed.
  claimOutput(pid: number): string;
  // With `deep`: that run's child and that child's child; none until both have started.
  deepPids(pid: number): readonly number[];
  // With `witness`: what progress.log held when that run was asked to end; '' when it was not asked.
  atEnd(pid: number): string;
  go(): void;
  release(): void;
  // Lets a script step {gate: name} go on.
  signal(name: string): void;
  // Ends every process the stub recorded, and removes its folder.
  dispose(): void;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function killQuietly(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

export function recordedLines(): readonly unknown[] {
  return fs
    .readFileSync(path.join(sources, 'claude-stream.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown);
}

export function makeStub(config: StubConfig = {}): Stub {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worker-stub-')));
  const program = path.join(dir, 'claude-stub.mjs');
  fs.copyFileSync(path.join(sources, 'stub-claude.mjs'), program);
  fs.writeFileSync(path.join(dir, 'stub.json'), JSON.stringify(config));
  const runs = (): readonly StubRun[] =>
    fs
      .readdirSync(dir)
      .filter((name) => /^run-\d+\.json$/.test(name))
      .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as StubRun);
  const textOf = (name: string): string => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8');
    } catch {
      return '';
    }
  };
  const deepPids = (pid: number): readonly number[] => JSON.parse(textOf(`deep-${pid}.json`) || '[]') as number[];
  return {
    dir,
    path: program,
    runs,
    stdin: (pid) => {
      try {
        return fs.readFileSync(path.join(dir, `stdin-${pid}.txt`), 'utf8');
      } catch {
        return '';
      }
    },
    inputClosed: (pid) => fs.existsSync(path.join(dir, `closed-${pid}`)),
    claimOutput: (pid) => textOf(`claim-${pid}.txt`),
    deepPids,
    atEnd: (pid) => textOf(`term-${pid}.txt`),
    go: () => fs.writeFileSync(path.join(dir, 'go'), ''),
    release: () => fs.writeFileSync(path.join(dir, 'release'), ''),
    signal: (name) => fs.writeFileSync(path.join(dir, name), ''),
    dispose: () => {
      for (const run of runs()) {
        killQuietly(run.pid);
        if (run.grandchildPid !== null) killQuietly(run.grandchildPid);
        for (const pid of deepPids(run.pid)) killQuietly(pid);
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
