// The worker's event streams: read with fetch, and opened again by itself when one is lost. Here are the reading both
// streams share and the app's own stream, GET /api/events; run-stream.ts follows one Feature's run.
import { checkAddress } from './address.js';
import { readFrames } from './frames.js';
import { createKnown, type Known } from './known.js';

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

export interface Connection {
  readonly url: string;
  // The worker has taken the connection.
  readonly onOpen?: () => void;
  readonly onEvent: (event: StreamEvent) => void;
}

type StreamHeaders = Readonly<Record<string, string>>;
// The headers of one connection, which may be waited for; null: it is not to be opened now.
type AskHeaders = () => StreamHeaders | null | Promise<StreamHeaders | null>;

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
  { url, onOpen, onEvent }: Connection, headers: StreamHeaders, signal: AbortSignal, heard: () => void,
): Promise<void> {
  const response = await fetch(url, { signal, headers });
  if (!response.ok || response.body === null) throw new Error(`the worker refused the stream (status ${response.status})`);
  onOpen?.();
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

// Reads nothing when there are no headers to send, or once the connection is given up while they were waited for.
async function open(
  connection: Connection, headers: AskHeaders, signal: AbortSignal, heard: () => void,
): Promise<void> {
  const given = await headers();
  if (given === null || signal.aborted) return;
  await read(connection, given, signal, heard);
}

// `connection` and `headers` are asked for each connection. Nothing is told after `close`.
export function keepOpen(
  connection: () => Connection, onLost: () => void, clock: StreamClock = TIMERS,
  headers: AskHeaders = () => ({}),
): EventStream {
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
      onLost();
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
    const { url, onOpen, onEvent } = connection();
    const told: Connection = {
      url,
      onOpen: () => {
        if (!closed) onOpen?.();
      },
      onEvent: (event) => {
        if (!closed) onEvent(event);
      },
    };
    open(told, headers, controller.signal, heard).then(lose, (error: unknown) => {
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

// The address of the stream, with the needs already known once there was a greeting.
function streamUrl(address: string, ids: readonly string[] | null): string {
  const url = `${address}/api/events`;
  return ids === null ? url : `${url}?known=${ids.map(encodeURIComponent).join(',')}`;
}

// What one connection tells about the known needs: only its first board is its greeting.
function noting(known: Known, askedWithout: boolean): (event: StreamEvent) => void {
  let greeted = false;
  return ({ name, data }) => {
    if (name === 'need') known.need(data);
    if (name === 'feature') known.card(data);
    if (name !== 'board') return;
    known.board(data, askedWithout && !greeted);
    greeted = true;
  };
}

// `known` may be handed from one stream to the next, so that a new address is asked with the same ids. `headers` are
// asked for each connection; the page gives none, as Electron adds what its requests need.
export function openStream(
  address: string, listener: StreamListener, clock: StreamClock = TIMERS, known: Known = createKnown(),
  headers: AskHeaders = () => ({}),
): EventStream {
  const worker = checkAddress(address);
  // A closed stream notes nothing: what it had not read is announced to the next one.
  const connection = (): Connection => {
    const ids = known.asked();
    const note = noting(known, ids === null);
    const onEvent = (event: StreamEvent) => {
      note(event);
      listener.onEvent(event);
    };
    return { url: streamUrl(worker, ids), onEvent };
  };
  return keepOpen(connection, listener.onLost, clock, headers);
}
