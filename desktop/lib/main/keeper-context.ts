// What the keeper remembers between two rounds, its waits, and what it says.
import type { SleepSignals } from './worker-health.js';
import type { KeeperOptions, KeeperState, Reason } from './worker-keeper.js';
import type { WorkerProcess } from './worker-process.js';

// The waits before each new try; the last one stays.
const WAITS_MS = [1_000, 5_000, 15_000, 30_000, 60_000] as const;
// A worker that answered this long starts the count again.
const STEADY_MS = 60_000;

export const CLOSED = Symbol('closed');
export type Listening = Awaited<WorkerProcess['listening']>;
export const addressOf = (port: number) => `http://127.0.0.1:${port}`;
// What the tries are counted for: the worker's own failures (crashed, frozen, could not start), or what
// keeps it from being started at all. Neither count carries over to the other.
export type Failure = 'worker' | 'blocked';

export interface Context {
  readonly options: KeeperOptions;
  readonly log: (line: string) => void;
  // The sleep signals for one watch at a time, so that endless restarts add no listeners.
  readonly sleep: SleepSignals;
  closed: boolean;
  everReady: boolean;
  said: string;
  tries: number;
  failing?: Failure | undefined;
  // A worker the app did not start was found on the port, and neither a refusal nor another program since.
  yours: boolean;
  // Ends the one thing being waited for.
  interrupt: () => void;
  // The app's own worker, until it has ended.
  worker?: WorkerProcess | undefined;
  listening?: Listening | undefined;
}

function oneWatch(sleep: SleepSignals): SleepSignals {
  let suspend = () => {};
  let resume = () => {};
  sleep.onSuspend(() => suspend());
  sleep.onResume(() => resume());
  return {
    onSuspend: (run) => { suspend = run; },
    onResume: (run) => { resume = run; },
  };
}

export function createContext(options: KeeperOptions): Context {
  return {
    options,
    log: options.log ?? (() => {}),
    sleep: oneWatch(options.sleep),
    closed: false,
    everReady: false,
    said: '',
    tries: 0,
    yours: false,
    interrupt: () => {},
  };
}

// Waits for `done`, or for closing. setUp answers with what tidies up after it.
export function waitFor<T>(context: Context, setUp: (done: (value: T) => void) => () => void): Promise<T | typeof CLOSED> {
  if (context.closed) return Promise.resolve(CLOSED);
  return new Promise((resolve) => {
    let settled = false;
    let tidy = () => {};
    const done = (value: T | typeof CLOSED) => {
      if (settled) return;
      settled = true;
      tidy();
      context.interrupt = () => {};
      resolve(value);
    };
    context.interrupt = () => done(CLOSED);
    tidy = setUp(done);
    if (settled) tidy();
  });
}

export const pause = (context: Context, ms: number) =>
  waitFor<void>(context, (done) => context.options.clock.after(ms, () => done()));

// Says which of the two this is, before its tries are read or counted.
export function failed(context: Context, kind: Failure): void {
  if (context.failing !== kind) context.tries = 0;
  context.failing = kind;
}

export async function retryLater(context: Context, kind: Failure): Promise<void> {
  failed(context, kind);
  const wait = WAITS_MS[Math.min(context.tries, WAITS_MS.length - 1)]!;
  context.tries += 1;
  await pause(context, wait);
}

function publish(context: Context, state: KeeperState): void {
  const text = JSON.stringify(state);
  if (context.closed || text === context.said) return;
  context.said = text;
  context.options.changed(state);
}

export function say(context: Context, reason: Reason, error?: string): void {
  const state = context.everReady ? 'reconnecting' : 'starting';
  publish(context, { state, reason, ...(error === undefined ? {} : { error }) });
}

export function ready(context: Context, port: number): void {
  context.everReady = true;
  publish(context, { state: 'ready', address: addressOf(port) });
}

export function countAgain(context: Context, readyAt: number, answeredAt: number): void {
  if (answeredAt - readyAt >= STEADY_MS) context.tries = 0;
}
