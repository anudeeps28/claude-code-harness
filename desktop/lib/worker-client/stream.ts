// The worker's event stream, GET /api/events: read with fetch, and opened again by itself when it is lost.
import { checkAddress } from './address.js';
import { readFrames } from './frames.js';

export interface StreamClock {
  // Runs once after `ms`; returns what cancels it.
  readonly after: (ms: number, run: () => void) => () => void;
}

export interface StreamEvent {
  readonly name: string;
  readonly data: unknown;
}

export interface StreamListener {
  readonly onEvent: (event: StreamEvent) => void;
  // A connection was lost; a new one is tried by itself.
  readonly onLost: () => void;
}

export interface EventStream {
  readonly close: () => void;
}

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;
// The worker pings every 15 s: this long without a byte and the connection is dead.
const SILENCE_MS = 45_000;

const TIMERS: StreamClock = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

// Reads one connection to its end; `heard` is told of every piece that arrives, pings too.
async function read(
  url: string, signal: AbortSignal, heard: () => void, onEvent: StreamListener['onEvent'],
): Promise<void> {
  const response = await fetch(url, { signal });
  if (!response.ok || response.body === null) throw new Error(`the worker refused the stream (status ${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done || signal.aborted) return;
    heard();
    const frames = readFrames(rest + decoder.decode(value, { stream: true }));
    rest = frames.rest;
    frames.events.forEach(onEvent);
  }
}

export function openStream(address: string, listener: StreamListener, clock: StreamClock = TIMERS): EventStream {
  const url = `${checkAddress(address)}/api/events`;
  let closed = false;
  let wait = FIRST_WAIT_MS;
  // Ends what is going on now: a connection, or the wait for the next one.
  let stop: () => void = () => undefined;

  const connect = (): void => {
    const controller = new AbortController();
    let silence: () => void = () => undefined;
    let over = false;
    const end = (): void => {
      over = true;
      silence();
      controller.abort();
    };
    const lose = (): void => {
      if (over) return;
      end();
      const delay = wait;
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
      stop = clock.after(delay, connect);
      listener.onLost();
    };
    const listen = (): void => {
      silence();
      silence = clock.after(SILENCE_MS, lose);
    };
    const heard = (): void => {
      wait = FIRST_WAIT_MS;
      listen();
    };
    stop = end;
    listen();
    const onEvent = (event: StreamEvent) => { if (!closed) listener.onEvent(event); };
    read(url, controller.signal, heard, onEvent).then(lose, (error: unknown) => {
      if (!over) console.warn("The worker's event stream was lost:", error);
      lose();
    });
  };

  connect();
  return {
    close: () => {
      closed = true;
      stop();
    },
  };
}
