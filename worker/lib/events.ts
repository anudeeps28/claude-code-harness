// The event hub behind GET /api/events: debounces file changes, recomputes the affected card and fans out what changed.
import type { Writable } from 'node:stream';
import type { Board } from './board-types.js';
import { createFanout } from './events-fanout.js';
import { boardFrame, locate, owedAfter, snapshotOf } from './events-owed.js';
import type { Owed, Target } from './events-owed.js';
import { onMergedAnswer } from './merged-prs.js';
import type { WatchChange } from './watch.js';

export const DEFAULT_DEBOUNCE_MS = 150;
export const DEFAULT_PING_MS = 15000;
// Continuous writes never leave the debounce quiet; the first event is still sent this long after the first write.
export const MAX_WAIT_MS = 500;
export { DRAIN_TIMEOUT_MS, MAX_BACKLOG_FLUSHES, MAX_BUFFERED_BYTES } from './events-fanout.js';

export interface EventHubOptions {
  // Builds the whole board from the files on disk, every time it is called.
  readonly board: () => Promise<Board>;
  // Default DEFAULT_DEBOUNCE_MS (150).
  readonly debounceMs?: number;
  // Default DEFAULT_PING_MS (15000).
  readonly pingMs?: number;
}

export interface EventHub {
  // Sends the `event: board` greeting to the client and keeps it for later events; removed when it emits 'close'.
  addClient(client: Writable): Promise<void>;
  notify(change: WatchChange): void;
  clientCount(): number;
  close(): void;
}

interface Pending {
  readonly timer: NodeJS.Timeout;
  readonly target: Target;
  readonly firstAt: number;
}

const FEATURE_PATH = /^tasks\/features\/([^/]+)\//;
const PHASE_PATH = /^tasks\/stories\/([^/]+)\/phase\.md$/;
const ISSUE_PATH = /^tasks\/issues\/([^/]+)\.md$/;
const TASKS_ROOT = /^tasks\/?$/;

function targetOf(change: WatchChange): Target | null {
  const { project, relPath } = change;
  const feature = relPath.match(FEATURE_PATH);
  if (feature !== null) return { kind: 'feature', project, fid: feature[1] as string };
  const phase = relPath.match(PHASE_PATH);
  if (phase !== null) return { kind: 'story', project, sid: phase[1] as string };
  const issue = relPath.match(ISSUE_PATH);
  if (issue !== null) return { kind: 'issue', project, id: issue[1] as string };
  if (TASKS_ROOT.test(relPath)) return { kind: 'project', project };
  return null;
}

function keyOf(target: Target): string {
  if (target.kind === 'feature') return `feature:${target.project}/${target.fid}`;
  if (target.kind === 'story') return `story:${target.project}/${target.sid}`;
  if (target.kind === 'issue') return `issue:${target.project}/${target.id}`;
  return `project:${target.project}`;
}

// Debounces the changes: one timer per target key, the last change wins, and the first write is never held past MAX_WAIT_MS.
function createDebouncer(debounceMs: number, onFire: (target: Target) => void) {
  const timers = new Map<string, Pending>();
  return {
    notify(target: Target): void {
      const key = keyOf(target);
      const pending = timers.get(key);
      if (pending !== undefined) clearTimeout(pending.timer);
      const firstAt = pending?.firstAt ?? Date.now();
      const delay = Math.max(0, Math.min(debounceMs, MAX_WAIT_MS - (Date.now() - firstAt)));
      const timer = setTimeout(() => {
        timers.delete(key);
        onFire(target);
      }, delay);
      timer.unref?.();
      timers.set(key, { timer, target, firstAt });
    },
    targets: (): readonly Target[] => [...timers.values()].map((p) => p.target),
    clear(): void {
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}

// Builds the board, keeping the newest by the order the builds started (an older build that finishes late never replaces it).
function createBuilder(source: () => Promise<Board>): () => Promise<Board> {
  let newest: { readonly seq: number; readonly board: Board } | null = null;
  let started = 0;
  return async () => {
    const seq = (started += 1);
    const board = await source();
    if (newest === null || seq > newest.seq) newest = { seq, board };
    return newest.board;
  };
}

// The state of every card as last sent or greeted. A flush advances only the keys it sent; a join adds absent keys.
function createBaseline() {
  let known = new Map<string, string>();
  return {
    get: (): ReadonlyMap<string, string> => known,
    advance(owed: readonly Owed[]): void {
      known = new Map([...known, ...owed.map((o): [string, string] => [o.key, o.state])]);
    },
    // The first client seeds the baseline; a later one only adds cards the baseline lacks, so a card another client
    // is still owed (its flush pending) stays owed.
    join(board: Board, first: boolean): void {
      const snapshot = snapshotOf(locate(board));
      known = first ? snapshot : new Map([...snapshot, ...known]);
    },
  };
}

function startPing(fanout: ReturnType<typeof createFanout>, pingMs: number): NodeJS.Timeout {
  const ping = setInterval(() => fanout.send([': ping\n\n']), pingMs);
  ping.unref?.();
  return ping;
}

export function createEventHub(options: EventHubOptions): EventHub {
  const fanout = createFanout();
  const baseline = createBaseline();
  const build = createBuilder(options.board);
  let joining = 0;
  let closed = false;

  // The flush's own target and every other card that differs and is not waiting for its own debounce.
  const flush = async (target: Target): Promise<void> => {
    if (fanout.size() === 0 && joining === 0) return;
    const board = await build();
    if (closed) return;
    const owed = owedAfter(locate(board), target, debouncer.targets(), board.projects, baseline.get());
    baseline.advance(owed);
    if (owed.length > 0) fanout.send(owed.map((o) => o.text));
  };

  const debouncer = createDebouncer(options.debounceMs ?? DEFAULT_DEBOUNCE_MS, (target) => {
    flush(target).catch((error: unknown) => console.warn(`events: ${keyOf(target)}: ${(error as Error).message}`));
  });
  const ping = startPing(fanout, options.pingMs ?? DEFAULT_PING_MS);
  // The board does not wait for a merge check, so its answer is a change of its own.
  const stopAnswers = onMergedAnswer((project) => debouncer.notify({ kind: 'project', project }));

  const addClient = async (client: Writable): Promise<void> => {
    joining += 1;
    const board = await build().finally(() => {
      joining -= 1;
    });
    // From here to the registration nothing awaits, so no flush can slip between the snapshot and the client.
    if (closed || client.destroyed) return;
    baseline.join(board, fanout.size() === 0);
    fanout.write(client, boardFrame(board));
    fanout.add(client);
  };

  return {
    addClient,
    notify(change) {
      const target = closed ? null : targetOf(change);
      if (target !== null) debouncer.notify(target);
    },
    clientCount: () => fanout.size(),
    close() {
      closed = true;
      clearInterval(ping);
      stopAnswers();
      debouncer.clear();
      fanout.close();
    },
  };
}
