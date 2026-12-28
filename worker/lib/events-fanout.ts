// The connected clients of the event hub: writes to them, and drops one that stops draining so it cannot grow memory without bound.
import type { Writable } from 'node:stream';

// A client whose write buffer has not drained for this long is dropped (a large greeting may take seconds on a slow link).
export const DRAIN_TIMEOUT_MS = 5000;
// A client that has not drained is dropped once this many more flushes (frame batches) have gone to it.
export const MAX_BACKLOG_FLUSHES = 20;
// A client with more than this much unsent text is dropped at once.
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

interface Stall {
  readonly timer: NodeJS.Timeout;
  backlog: number;
}

// The clients whose last write has not drained: each one's drop timer and the flushes made since.
function createStallTracker(drop: (client: Writable) => void) {
  const stalled = new Map<Writable, Stall>();
  const clear = (client: Writable): void => {
    const entry = stalled.get(client);
    if (entry !== undefined) clearTimeout(entry.timer);
    stalled.delete(client);
  };
  const stall = (client: Writable): void => {
    const timer = setTimeout(() => drop(client), DRAIN_TIMEOUT_MS);
    timer.unref?.();
    stalled.set(client, { timer, backlog: 0 });
    client.once('drain', () => clear(client));
  };
  return { stalled, clear, stall };
}

// `maxBacklog`: how many flushes a client that has not drained may still owe.
export function createFanout(maxBacklog = MAX_BACKLOG_FLUSHES) {
  const clients = new Set<Writable>();
  const tracker = createStallTracker((client) => drop(client));
  const { stalled } = tracker;

  const forget = (client: Writable): void => {
    clients.delete(client);
    tracker.clear(client);
  };
  const drop = (client: Writable): void => {
    forget(client);
    client.destroy();
  };
  // One write: it never counts toward the backlog (the greeting goes through here too).
  const write = (client: Writable, text: string): void => {
    if (client.destroyed || !client.writable) return;
    const drained = client.write(text);
    if (client.writableLength > MAX_BUFFERED_BYTES) return drop(client);
    if (!drained && !stalled.has(client)) tracker.stall(client);
  };
  // One flush to one client: a client that was already stalled owes one more flush to its backlog.
  const sendTo = (client: Writable, texts: readonly string[]): void => {
    if (texts.length === 0) return;
    const entry = stalled.get(client);
    for (const text of texts) write(client, text);
    if (entry === undefined || stalled.get(client) !== entry) return;
    entry.backlog += 1;
    if (entry.backlog > maxBacklog) drop(client);
  };
  const add = (client: Writable): void => {
    if (client.destroyed) return;
    clients.add(client);
    client.once('close', () => forget(client));
  };
  const close = (): void => {
    for (const client of [...clients]) {
      forget(client);
      client.end();
    }
  };

  return {
    write,
    // `own` gives what only that client is owed, after what all of them get.
    send: (texts: readonly string[], own?: (client: Writable) => readonly string[]): void => {
      for (const client of [...clients]) sendTo(client, own === undefined ? texts : [...texts, ...own(client)]);
    },
    add,
    size: (): number => clients.size,
    close,
  };
}
