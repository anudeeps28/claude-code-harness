// What the app does with its worker: asks the port, starts, watches, starts again, waits.
import {
  addressOf, blocked, CLOSED, type Context, countAgain, createContext, failed, type Listening, pause, ready, retryLater, say,
  waitFor,
} from './keeper-context.js';
import { errorText } from './log-filter.js';
import type { LogFacts } from './log.js';
import { type Clock, type Health, type SleepSignals, watchHealth } from './worker-health.js';
import { PortVariableError } from './worker-port.js';
import { PROBE_LIMIT_MS, type Probe } from './worker-probe.js';
import type { WorkerEnd, WorkerProcess } from './worker-process.js';

export type Reason =
  | 'crashed' | 'keeps-stopping' | 'frozen' | 'start-failed' | 'not-built' | 'settings' | 'too-old' | 'gone'
  | 'not-answering' | 'port-variable' | 'no-worker' | 'not-proven';

export type KeeperState =
  | { readonly state: 'ready'; readonly address: string }
  // error: the worker's last error line, or what is wrong with the settings file.
  | { readonly state: 'starting' | 'reconnecting'; readonly reason?: Reason; readonly error?: string };

export interface KeeperOptions {
  // The configured port; 0 means a free one. Fails when the settings file cannot be used.
  readonly port: () => Promise<number>;
  readonly built: () => boolean;
  // False: it never starts a worker, and only uses one that answers. Without it, true.
  readonly mayStart?: boolean;
  readonly probe: (port: number, limitMs?: number) => Promise<Probe>;
  // One per start.
  readonly createProcess: () => WorkerProcess;
  readonly clock: Clock;
  readonly sleep: SleepSignals;
  readonly changed: (state: KeeperState) => void;
  // One line for each worker started, found, lost or stopped.
  readonly log?: (line: string) => void;
  // Each event for the app's log, with its facts and, when there is one, the full error.
  readonly record?: (event: string, facts: LogFacts, error?: string) => void;
}

export interface WorkerKeeper {
  readonly start: () => void;
  // Resolves once the worker it started has ended.
  readonly stop: () => Promise<void>;
}

const QUICK_TRIES = 3;
// From the spawn to the first answer.
const START_LIMIT_MS = 10_000;
const FIRST_ANSWER_AGAIN_MS = 200;
const ASK_AGAIN_MS = 2_000;
const ASK_SILENT_AGAIN_MS = 5_000;
const SILENT_ASKS = 3;

function watch(context: Context, port: number, report: (health: Health, answer?: Probe) => void): () => void {
  const { probe, clock } = context.options;
  return watchHealth({ probe: (limitMs) => probe(port, limitMs), clock, sleep: context.sleep, report });
}

// Uses a worker that already answers, until it is gone. It is never stopped, and none is started beside it.
async function useFound(context: Context, port: number): Promise<void> {
  const { clock } = context.options;
  context.yours = true;
  context.log(`worker found, left alone on close: ${addressOf(port)}`);
  context.record('worker-found', { address: addressOf(port) });
  ready(context, port);
  const readyAt = clock.now();
  let answeredAt = readyAt;
  // replaced: something answers in its place that cannot be used.
  const loss = await waitFor<'gone' | 'replaced'>(context, (done) => watch(context, port, (health, answer) => {
    if (health === 'gone') return done(answer === 'not-proven' || answer === 'too-old' ? 'replaced' : 'gone');
    if (health === 'frozen') return blocked(context, port, 'not-answering');
    answeredAt = clock.now();
    ready(context, port);
  }));
  if (loss === CLOSED) return;
  countAgain(context, readyAt, answeredAt);
  context.log(`worker lost (${loss}): ${addressOf(port)}`);
  // The next round asks at once and says which it is: it is not gone, and none is started.
  if (loss === 'replaced') return;
  context.record('worker-gone', { address: addressOf(port), reason: 'it no longer answers' });
  say(context, context.options.mayStart === false ? 'no-worker' : 'gone');
  await pause(context, ASK_AGAIN_MS);
}

// The start line and then the first answer; null when the worker ends first or takes too long.
function awaitStart(context: Context, worker: WorkerProcess): Promise<Listening | null | typeof CLOSED> {
  const { probe, clock } = context.options;
  return waitFor<Listening | null>(context, (done) => {
    let over = false;
    let cancelAgain = () => {};
    let cancelLimit = () => {};
    // What comes before the spawn, reading PATH, has its own limit.
    void worker.spawned.then(() => {
      if (!over) cancelLimit = clock.after(START_LIMIT_MS, () => done(null));
    });
    const ask = async (listening: Listening) => {
      const answer = await probe(listening.port, PROBE_LIMIT_MS);
      if (over) return;
      if (answer === 'usable') done(listening);
      else cancelAgain = clock.after(FIRST_ANSWER_AGAIN_MS, () => void ask(listening));
    };
    void worker.ended.then(() => done(null));
    void worker.listening.then((listening) => {
      if (over) return;
      context.listening = listening;
      context.log(`worker started: process ${listening.pid} at ${addressOf(listening.port)}`);
      void ask(listening);
    });
    return () => {
      over = true;
      cancelLimit();
      cancelAgain();
    };
  });
}

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

// A worker of the app that ended by itself, or did not start.
function crashed(context: Context, end: WorkerEnd, lived: number, reason: Reason): void {
  // Below these two the screen names the log, so the line says why. What the screen shows is in the error.
  const named = reason === 'start-failed' || reason === 'keeps-stopping';
  context.record('worker-crashed', {
    what: reason === 'start-failed' ? 'did not start' : 'ended by itself',
    ...(end.signal ? { signal: end.signal } : end.code === null ? {} : { code: end.code }),
    lived: seconds(lived),
    ...(named ? { reason } : {}),
  }, end.error);
}

// The worker's end, once it has ended.
async function ending(context: Context, worker: WorkerProcess, stop: boolean): Promise<WorkerEnd> {
  if (stop) await worker.stop();
  const end = await worker.ended;
  context.worker = undefined;
  context.listening = undefined;
  return end;
}

async function watchOwn(
  context: Context, worker: WorkerProcess, { port, pid }: Listening, asked: number, startedAt: number,
): Promise<void> {
  const { clock } = context.options;
  context.record('worker-started', { address: addressOf(port), pid, 'port-asked': asked });
  ready(context, port);
  const readyAt = clock.now();
  let answeredAt = readyAt;
  const loss = await waitFor<'crashed' | 'frozen'>(context, (done) => {
    void worker.ended.then(() => done('crashed'));
    return watch(context, port, (health) => {
      if (health === 'frozen') return done('frozen');
      if (health !== 'answers') return;
      answeredAt = clock.now();
      ready(context, port);
    });
  });
  if (loss === CLOSED) return;
  countAgain(context, readyAt, loss === 'frozen' ? answeredAt : clock.now());
  context.log(`worker lost (${loss}): process ${pid} at ${addressOf(port)}`);
  failed(context, 'worker');
  const reason: Reason = loss === 'frozen' ? 'frozen' : context.tries < QUICK_TRIES ? 'crashed' : 'keeps-stopping';
  if (loss === 'frozen') {
    context.record('worker-frozen', { address: addressOf(port), pid, 'silent-for': seconds(clock.now() - answeredAt) });
    say(context, reason);
  }
  const lostAt = clock.now();
  const end = await ending(context, worker, loss === 'frozen');
  // Lived up to its end, not to when its output was read.
  if (loss === 'crashed') crashed(context, end, lostAt - startedAt, reason);
  say(context, reason, end.lastError);
  await retryLater(context, 'worker');
}

async function runOwn(context: Context, port: number): Promise<void> {
  const worker = context.options.createProcess();
  context.worker = worker;
  const startedAt = context.options.clock.now();
  worker.start(port);
  const listening = await awaitStart(context, worker);
  if (listening === CLOSED) return;
  if (listening !== null) return watchOwn(context, worker, listening, port, startedAt);
  const end = await ending(context, worker, true);
  crashed(context, end, context.options.clock.now() - startedAt, 'start-failed');
  say(context, 'start-failed', end.lastError);
  await retryLater(context, 'worker');
}

// A port that accepts and never answers is asked three times, unless a worker is known to be there.
async function ask(context: Context, port: number): Promise<Probe> {
  let answer: Probe = 'silent';
  for (let asked = 0; asked < SILENT_ASKS && answer === 'silent' && !context.closed; asked += 1) {
    answer = await context.options.probe(port, PROBE_LIMIT_MS);
    if (context.yours) break;
  }
  return answer;
}

async function round(context: Context): Promise<void> {
  let port: number;
  try {
    port = await context.options.port();
  } catch (error) {
    say(context, error instanceof PortVariableError ? 'port-variable' : 'settings', (error as Error).message);
    return retryLater(context, 'blocked');
  }
  const answer = port === 0 ? 'none' : await ask(context, port);
  if (context.closed) return;
  if (answer === 'usable') return useFound(context, port);
  // One that cannot prove itself may be the person's own older worker, so none is started beside it either.
  if (answer === 'too-old' || answer === 'not-proven' || (answer === 'silent' && context.yours)) {
    context.yours = true;
    blocked(context, port, answer === 'silent' ? 'not-answering' : answer);
    await pause(context, answer === 'silent' ? ASK_SILENT_AGAIN_MS : ASK_AGAIN_MS);
    return;
  }
  context.yours = false;
  if (context.options.mayStart === false) {
    say(context, 'no-worker');
    await pause(context, ASK_AGAIN_MS);
    return;
  }
  if (!context.options.built()) {
    say(context, 'not-built');
    return retryLater(context, 'blocked');
  }
  // Any other program on the port is left alone, and the worker takes a free one.
  return runOwn(context, answer === 'none' ? port : 0);
}

async function keep(context: Context): Promise<void> {
  while (!context.closed) {
    try {
      await round(context);
    } catch (error) {
      context.log(`the worker could not be looked after: ${String(error)}`);
      context.record('app-error', {}, errorText(error));
      await retryLater(context, 'blocked');
    }
  }
}

async function close(context: Context): Promise<void> {
  context.closed = true;
  context.interrupt();
  const { worker } = context;
  if (!worker) return;
  const { listening } = context;
  await worker.stop();
  const end = await worker.ended;
  context.record('worker-stopped', {
    how: end.forced ? 'by force after 15 s' : 'by itself',
    ...(listening ? { pid: listening.pid } : {}),
  });
  context.log(listening
    ? `worker stopped: process ${listening.pid} at ${addressOf(listening.port)}`
    : 'worker stopped while it was starting');
}

export function createWorkerKeeper(options: KeeperOptions): WorkerKeeper {
  const context = createContext(options);
  let running: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  return {
    start: () => {
      if (!closing) running ??= keep(context);
    },
    stop: () => (closing ??= close(context)),
  };
}
