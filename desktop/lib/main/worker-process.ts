// One worker process. With worker-env.ts, the only file that starts a program.
import { spawn, type SpawnOptions } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { workerEnv } from './worker-env.js';

// What this file uses of a ChildProcess.
export interface WorkerChild extends EventEmitter {
  readonly pid?: number;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SpawnWorker = (command: string, args: readonly string[], options: SpawnOptions) => WorkerChild;

export const spawnProgram: SpawnWorker = (command, args, options) => spawn(command, args, options) as WorkerChild;

export interface WorkerProcessOptions {
  readonly spawn: SpawnWorker;
  readonly execPath: string;
  readonly mainFile: string;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly fromTerminal: boolean;
}

export interface WorkerEnd {
  readonly code: number | null;
  // The last line of its standard error that is not part of a stack trace.
  readonly lastError?: string;
}

export interface WorkerProcess {
  // On the port given, 0 for a free one.
  readonly start: (port?: number) => void;
  // Once the program is spawned. Never settles when it is not.
  readonly spawned: Promise<void>;
  // Its start line. Never settles when it ends without one.
  readonly listening: Promise<{ readonly port: number; readonly pid: number }>;
  // Once, when it has ended.
  readonly ended: Promise<WorkerEnd>;
  // Resolves once the worker has ended.
  readonly stop: () => Promise<void>;
}

const STOP_LIMIT_MS = 15_000;
// How long its output may stay open after it has exited.
const DRAIN_LIMIT_MS = 1_000;
const ERROR_TAIL = 64 * 1024;
const LINE_TAIL = 1024;
const ERROR_LINE_LIMIT = 300;
const START_LINE = /worker listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/;

// The last line that says what went wrong: no stack line, no list of the error's fields, no version footer.
function lastErrorLine(printed: string): string | undefined {
  let inFields = false;
  const said = printed.split(/\r?\n/).filter((line) => {
    if (inFields) {
      inFields = line !== '}';
      return false;
    }
    if (/^\s+at /.test(line)) {
      inFields = line.endsWith('{');
      return false;
    }
    return line.trim() !== '' && !/^Node\.js v\d/.test(line);
  });
  return said.at(-1)?.trim().slice(0, ERROR_LINE_LIMIT);
}

interface Reports {
  readonly listening: (value: { port: number; pid: number }) => void;
  readonly ended: (value: WorkerEnd) => void;
}

function readStartLine(child: WorkerChild, listening: Reports['listening']): void {
  let tail = '';
  let found = false;
  // Read to the end, also after the line, so the worker never blocks on a full pipe.
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (found) return;
    tail = (tail + chunk).slice(-LINE_TAIL);
    const line = START_LINE.exec(tail);
    if (!line) return;
    found = true;
    listening({ port: Number(line[1]), pid: child.pid ?? 0 });
  });
}

// Reports its start line, and once its end.
function follow(child: WorkerChild, reports: Reports): void {
  let errors = '';
  let drain: NodeJS.Timeout | undefined;
  let over = false;
  const finish = (code: number | null) => {
    if (over) return;
    over = true;
    clearTimeout(drain);
    const lastError = lastErrorLine(errors);
    reports.ended(lastError === undefined ? { code } : { code, lastError });
  };
  readStartLine(child, reports.listening);
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { errors = (errors + chunk).slice(-ERROR_TAIL); });
  // Writing to a worker that has gone is not an error of the app.
  child.stdin.on('error', (error) => console.error(`the worker's input: ${error.message}`));
  child.on('error', (error: Error) => {
    errors = `${errors}\n${error.message}`;
    if (child.pid === undefined) finish(null);
  });
  child.on('exit', (code: number | null) => { drain = setTimeout(() => finish(code), DRAIN_LIMIT_MS); });
  child.on('close', (code: number | null) => finish(code));
}

async function launch(options: WorkerProcessOptions, port: number | undefined, wanted: () => boolean) {
  const { platform, fromTerminal } = options;
  const env = await workerEnv(options.baseEnv, { platform, fromTerminal });
  if (!wanted()) return undefined;
  return options.spawn(options.execPath, [options.mainFile], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...env,
      ...(port === undefined ? {} : { HARNESS_WORKER_PORT: String(port) }),
      ELECTRON_RUN_AS_NODE: '1',
      HARNESS_STOP_ON_STDIN_END: '1',
    },
  });
}

// Closes its input, and ends it by force when that was not enough.
async function endChild(child: WorkerChild, ended: Promise<WorkerEnd>): Promise<void> {
  child.stdin.end();
  const force = setTimeout(() => child.kill('SIGKILL'), STOP_LIMIT_MS);
  await ended;
  clearTimeout(force);
}

export function createWorkerProcess(options: WorkerProcessOptions): WorkerProcess {
  let listened!: Reports['listening'];
  let finished!: Reports['ended'];
  const listening = new Promise<{ port: number; pid: number }>((resolve) => { listened = resolve; });
  const ended = new Promise<WorkerEnd>((resolve) => { finished = resolve; });
  let spawnedNow!: () => void;
  const spawned = new Promise<void>((resolve) => { spawnedNow = resolve; });
  let over = false;
  void ended.then(() => { over = true; });
  let child: WorkerChild | undefined;
  let launched: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (port: number | undefined) => {
    try {
      child = await launch(options, port, () => !stopping);
      if (!child) return finished({ code: null });
      follow(child, { listening: listened, ended: finished });
      spawnedNow();
    } catch (error) {
      finished({ code: null, lastError: (error as Error).message.slice(0, ERROR_LINE_LIMIT) });
    }
  };
  const end = async () => {
    // With a child at hand its input is closed at once; without one, the start under way is waited for.
    if (!child) await launched;
    if (child && !over) await endChild(child, ended);
  };
  return {
    start: (port) => {
      if (!stopping) launched ??= run(port);
    },
    spawned,
    listening,
    ended,
    stop: () => (stopping ??= end()),
  };
}
