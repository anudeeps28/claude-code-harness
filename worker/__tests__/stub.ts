// A per-test copy of the stand-in `claude` (fixtures/stub-claude.mjs) and what it recorded (not a test file).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Compiled to worker/dist/__tests__; the stub and the fixtures stay in worker/__tests__/fixtures.
const sources = path.resolve(here, '..', '..', '__tests__', 'fixtures');
interface Known {
  readonly pid: number;
  readonly at: number | undefined;
}
const { stillThere, stillThereSoon } = createRequire(import.meta.url)(path.join(sources, 'still-there.cjs')) as {
  stillThere(known: readonly Known[]): readonly unknown[];
  stillThereSoon<T extends Known>(known: readonly T[]): Promise<readonly T[]>;
};

export interface StubConfig {
  // Recorded in place of the program's real id (see stub-reuse.test.ts).
  readonly pid?: number;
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
  // How many earlier runs had the same id: Windows gives an ended program's id to a new one at once.
  readonly nth: number;
  readonly ppid: number;
  readonly script: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  // `keyHash` is the sha256 of the ANTHROPIC_API_KEY the program received, or null when it received none.
  readonly env: { readonly safetyAllow: string | null; readonly unlistedAccepted: string | null; readonly sessionStateEvents: string | null; readonly keyHash: string | null };
  readonly grandchildPid: number | null;
  // At the moment the program started: the commit checked out in its working folder, and the other runs still alive
  // (only with `noteOthers`).
  readonly head: string | null;
  readonly alive: readonly number[];
  // When this was written: the program and its child had started by then.
  readonly recordedAt: number;
}

// A run, or its process id: then the newest run that had it.
export type RunRef = number | StubRun;

export interface Stub {
  readonly dir: string;
  readonly path: string;
  // The runs, without those of `before`: each id in it stands for one run, the oldest that had it first.
  runs(before?: readonly number[]): readonly StubRun[];
  // Everything written to that run's stdin so far.
  stdin(run: RunRef): string;
  // Whether that run's stdin has been closed.
  inputClosed(pid: number): boolean;
  // What that run's claim of its Feature printed (script step {claim: true}); '' until it has claimed.
  claimOutput(run: RunRef): string;
  // With `deep`: that run's child and that child's child; none until both have started.
  deepPids(pid: number): readonly number[];
  // With `witness`: what progress.log held when that run was asked to end; '' when it was not asked.
  atEnd(pid: number): string;
  go(): void;
  release(): void;
  // Lets a script step {gate: name} go on.
  signal(name: string): void;
  // From now on each run records `alive`. Not by itself, as the look takes about a second on Windows.
  noteOthers(): void;
  // Ends every process the stub recorded, and removes its folder.
  dispose(): void;
}

// For an id: a moment at which the newest program of a test that has it had started.
let startedBy: ReadonlyMap<number, number> = new Map();

export function noteStarted(pid: number, at: number): void {
  startedBy = new Map([...startedBy, [pid, Math.max(at, startedBy.get(pid) ?? 0)]]);
}

// Whether that run, or the newest program noted with that id, is still there: never another one that has its id now.
// On Windows each call holds this process up for about a second: use `aliveOf` in a loop, and where the server under
// test runs in this process.
export function isAlive(ref: RunRef): boolean {
  return stillThere([knownOf(ref)]).length > 0;
}

// Those of `refs` for which `isAlive` holds, in one look for all of them.
export async function aliveOf(refs: readonly RunRef[]): Promise<readonly RunRef[]> {
  return (await stillThereSoon(refs.map((ref) => ({ ...knownOf(ref), ref })))).map(({ ref }) => ref);
}

const knownOf = (ref: RunRef): Known => (typeof ref === 'number' ? { pid: ref, at: startedBy.get(ref) } : { pid: ref.pid, at: ref.recordedAt });

export function killQuietly(ref: RunRef): void {
  try {
    if (isAlive(ref)) process.kill(typeof ref === 'number' ? ref : ref.pid, 'SIGKILL');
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
  fs.copyFileSync(path.join(sources, 'still-there.cjs'), path.join(dir, 'still-there.cjs'));
  fs.writeFileSync(path.join(dir, 'stub.json'), JSON.stringify(config));
  const runs = (before: readonly number[] = []): readonly StubRun[] => {
    const all = fs
      .readdirSync(dir)
      .filter((name) => /^run-\d+\.\d+\.json$/.test(name))
      .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as StubRun);
    for (const run of all) for (const pid of [run.pid, run.grandchildPid]) if (pid !== null) noteStarted(pid, run.recordedAt);
    return all
      .filter((run) => run.nth >= before.filter((pid) => pid === run.pid).length)
      .sort((a, b) => a.nth - b.nth);
  };
  const newest = (pid: number): StubRun | undefined => runs().filter((run) => run.pid === pid).at(-1);
  const fileOf = (kind: string, ref: RunRef): string => {
    const run = typeof ref === 'number' ? newest(ref) : ref;
    return path.join(dir, `${kind}-${run?.pid}.${run?.nth}.txt`);
  };
  const textOf = (kind: string, ref: RunRef): string => {
    try {
      return fs.readFileSync(fileOf(kind, ref), 'utf8');
    } catch {
      return '';
    }
  };
  const deepPids = (pid: number): readonly number[] => {
    const ids = JSON.parse(textOf('deep', pid) || '[]') as number[];
    for (const id of ids) noteStarted(id, fs.statSync(fileOf('deep', pid)).mtimeMs);
    return ids;
  };
  return {
    dir,
    path: program,
    runs,
    stdin: (run) => textOf('stdin', run),
    inputClosed: (pid) => fs.existsSync(fileOf('closed', pid)),
    claimOutput: (run) => textOf('claim', run),
    deepPids,
    atEnd: (pid) => textOf('term', pid),
    go: () => fs.writeFileSync(path.join(dir, 'go'), ''),
    release: () => fs.writeFileSync(path.join(dir, 'release'), ''),
    signal: (name) => fs.writeFileSync(path.join(dir, name), ''),
    noteOthers: () => fs.writeFileSync(path.join(dir, 'note-others'), ''),
    dispose: () => {
      // Of runs that shared an id only the newest: the children of an ended one may be somebody else's ids by now.
      for (const run of runs().filter((r) => r.nth === newest(r.pid)?.nth)) {
        killQuietly(run);
        if (run.grandchildPid !== null) killQuietly(run.grandchildPid);
        for (const pid of deepPids(run.pid)) killQuietly(pid);
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
