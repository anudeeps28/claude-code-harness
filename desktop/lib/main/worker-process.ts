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
  // The first line of the error that ended it. Nothing else it printed: that may hold a title.
  readonly lastError?: string;
  // The signal that ended it, when one did.
  readonly signal?: NodeJS.Signals;
  // The lines of the error that ended it, as it printed them.
  readonly error?: string;
  // True when the app ended it by force.
  readonly forced?: boolean;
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
// Long enough to hold the whole of an error with a long message.
const ERROR_TAIL = 256 * 1024;
const LINE_TAIL = 1024;
const ERROR_LINE_LIMIT = 300;
const START_LINE = /worker listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/;

// What the worker prints before the error that ends it; see worker/lib/main.ts.
const ERROR_MARK = 'harness-worker: ended by this error:';
// Node ends what it prints for an error nobody caught with its version.
const NODE_FOOTER = /^Node\.js v\d/;
// The marker as a whole line.
const MARK_LINE = new RegExp(`(?:^|\n)${ERROR_MARK}\r?\n`);
// Kept off the end of an error that was too long, so that half a key cannot slip past the log's filter.
const CUT_EDGE = 4 * 1024;
const ERROR_HEAD = /^[\w$]{0,80}(?:Error|Exception)(?: \[\w+\])?(?::|$)/;

// From the line that names an error to the end of its stack and causes.
function errorFrom(lines: readonly string[]): string {
  let framed = false;
  const end = lines.findIndex((line) => {
    const frame = /^\s+at /.test(line);
    framed ||= frame;
    return framed && !frame && !line.startsWith('Caused by: ');
  });
  const block = end < 0 ? lines : lines.slice(0, end);
  // Node opens the list of the error's other fields on the last line of the stack.
  return (framed ? block : block.slice(0, 1)).join('\n').replace(/ \{$/, '').trimEnd();
}

// The lines of the error that ended it, and nothing it printed before; undefined when it named none. An
// error without the worker's marker or Node's footer is one the worker handled and went on after. A start that
// Node itself refuses has neither: it is the first line that begins with the path of the program. Electron may
// go on with options of its own that nobody set.
function endingError(printed: string, program: string): string | undefined {
  const lines = printed.split(/\r?\n/);
  const mark = lines.lastIndexOf(ERROR_MARK);
  if (mark >= 0) return lines.slice(mark + 1).join('\n').trimEnd() || undefined;
  const last = (of: readonly string[], wanted: RegExp) => of.reduce((at, line, i) => (wanted.test(line) ? i : at), -1);
  const fatal = last(lines, /^FATAL ERROR/);
  if (fatal >= 0) return lines[fatal];
  const head = last(lines.slice(0, Math.max(last(lines, NODE_FOOTER), 0)), ERROR_HEAD);
  if (head >= 0) return errorFrom(lines.slice(head));
  return lines.find((line) => line.startsWith(`${program}: `));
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

// How it ended, from how it exited and what it printed on standard error.
function endOf(
  code: number | null, signal: NodeJS.Signals | null, printed: string, forced: boolean, program: string,
  notStarted?: string,
): WorkerEnd {
  const error = notStarted ?? endingError(printed, program);
  const lastError = error?.split('\n')[0]!.slice(0, ERROR_LINE_LIMIT);
  return {
    code,
    ...(signal ? { signal } : {}),
    ...(lastError === undefined ? {} : { lastError }),
    ...(error === undefined ? {} : { error }),
    ...(forced ? { forced } : {}),
  };
}

// What it printed on standard error: its end, or from the marker line on the first part of the error.
function keepErrors(stream: Readable): () => string {
  let errors = '';
  let cut = false;
  let marked = false;
  let long = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    if (long) return;
    errors += chunk;
    if (!marked) {
      // The marker may have come in two pieces.
      const from = Math.max(0, errors.length - chunk.length - ERROR_MARK.length - 2);
      const found = MARK_LINE.exec(errors.slice(from));
      if (found) {
        marked = true;
        errors = errors.slice(from + found.index);
      }
    }
    if (errors.length <= ERROR_TAIL) return;
    if (marked) {
      long = true;
      errors = `${errors.slice(0, ERROR_TAIL - CUT_EDGE)}\n(cut)`;
    } else {
      cut = true;
      errors = errors.slice(-ERROR_TAIL);
    }
  });
  // After a cut the first line is a piece of one, which may be a piece of a key.
  return () => (cut && !marked ? errors.slice(errors.indexOf('\n') + 1 || errors.length) : errors);
}

// Reports its start line, and once its end.
function follow(child: WorkerChild, reports: Reports, forced: () => boolean, program: string): void {
  const printed = keepErrors(child.stderr);
  // Why the program could not be started, when it could not.
  let notStarted: string | undefined;
  let drain: NodeJS.Timeout | undefined;
  let over = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (over) return;
    over = true;
    clearTimeout(drain);
    reports.ended(endOf(code, signal, printed(), forced(), program, notStarted));
  };
  readStartLine(child, reports.listening);
  // Writing to a worker that has gone is not an error of the app.
  child.stdin.on('error', (error) => console.error(`the worker's input: ${error.message}`));
  child.on('error', (error: Error) => {
    if (child.pid !== undefined) return console.error(`the worker: ${error.message}`);
    notStarted = String(error);
    finish(null, null);
  });
  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    drain = setTimeout(() => finish(code, signal), DRAIN_LIMIT_MS);
  });
  child.on('close', (code: number | null, signal: NodeJS.Signals | null) => finish(code, signal));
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
async function endChild(child: WorkerChild, ended: Promise<WorkerEnd>, forcing: () => void): Promise<void> {
  child.stdin.end();
  const force = setTimeout(() => {
    forcing();
    child.kill('SIGKILL');
  }, STOP_LIMIT_MS);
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
  let forced = false;
  void ended.then(() => { over = true; });
  let child: WorkerChild | undefined;
  let launched: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (port: number | undefined) => {
    try {
      child = await launch(options, port, () => !stopping);
      if (!child) return finished({ code: null });
      follow(child, { listening: listened, ended: finished }, () => forced, options.execPath);
      spawnedNow();
    } catch (error) {
      const lastError = (error as Error).message.slice(0, ERROR_LINE_LIMIT);
      finished({ code: null, lastError, error: String(error) });
    }
  };
  const end = async () => {
    // With a child at hand its input is closed at once; without one, the start under way is waited for.
    if (!child) await launched;
    if (child && !over) await endChild(child, ended, () => { forced = true; });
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
