// The event hub behind GET /api/events: debounces file changes, recomputes the affected card and fans out what changed.
import type { Writable } from 'node:stream';
import type { Board } from './board-types.js';
import type { Project } from './projects.js';
import { createFanout } from './events-fanout.js';
import { createStamps } from './events-detail.js';
import { createNeedTracker } from './events-need.js';
import { boardFrame, frame, keysOf, locate, owedAfter } from './events-owed.js';
import { createSpacer, startLook } from './events-run.js';
import type { FeatureRef } from './events-run.js';
import type { Target } from './events-owed.js';
import { createSent, startRecheck } from './events-recheck.js';
import { onLookupAnswer } from './platform-lookup.js';
import type { WatchChange } from './watch.js';

export const DEFAULT_DEBOUNCE_MS = 150;
export const DEFAULT_PING_MS = 15000;
// Continuous writes never leave the debounce quiet; the first event is still sent this long after the first write.
export const MAX_WAIT_MS = 500;
export { DRAIN_TIMEOUT_MS, MAX_BACKLOG_FLUSHES, MAX_BUFFERED_BYTES } from './events-fanout.js';

export interface EventHubOptions {
  // Builds the whole board from the files on disk, every time it is called.
  readonly board: () => Promise<Board>;
  // The registered projects as they are when called: nothing is told of one that left while its board was built.
  readonly projects?: () => readonly Project[];
  // Default DEFAULT_DEBOUNCE_MS (150).
  readonly debounceMs?: number;
  // Default DEFAULT_PING_MS (15000).
  readonly pingMs?: number;
  // The percent of the context a run has used, so that a change of it is told of; null when it is not known.
  readonly context?: (project: string, fid: string) => number | null;
  // Which sub-agents of a run are at work, so that a change of it is told of; empty with none.
  readonly atWork?: (project: string, fid: string) => string;
}

export interface EventHub {
  // Sends the `event: board` greeting to the client and keeps it for later events; removed when it emits 'close'.
  // `known` are the ids of the needs it was already told of; null when it says nothing of them.
  addClient(client: Writable, known?: readonly string[] | null): Promise<void>;
  notify(change: WatchChange): void;
  clientCount(): number;
  close(): void;
}

interface Pending {
  readonly timer: NodeJS.Timeout;
  readonly target: Target;
  readonly firstAt: number;
}

// The folder alone too: a removed Feature is not always reported file by file.
const FEATURE_PATH = /^tasks\/features\/([^/]+)(?:\/|$)/;
const PHASE_PATH = /^tasks\/stories\/([^/]+)\/phase\.md$/;
const ISSUE_PATH = /^tasks\/issues\/([^/]+)\.md$/;
const TASKS_ROOT = /^tasks\/?$/;
const STEPS_PATH = /^tasks\/features\/([^/]+)\/steps\.jsonl$/;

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
  // One key for every project's refresh: a flush sends every card that differs, so one board build serves them all.
  return 'project';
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

// Whether the board holds a project that has been removed since its build began.
function outdated(board: Board, registered: readonly Project[] | undefined): boolean {
  return registered !== undefined && board.projects.some((p) => !registered.some((r) => r.id === p.id && r.path === p.path));
}

// Builds the board, keeping the newest by the order the builds started (an older build that finishes late never replaces
// it). One that holds a removed project is never given out: it is built again.
function createBuilder({ board: source, projects }: EventHubOptions) {
  let newest: { readonly seq: number; readonly board: Board } | null = null;
  let started = 0;
  const build = async (): Promise<Board> => {
    const seq = (started += 1);
    const board = await source();
    if (newest === null || seq > newest.seq) newest = { seq, board };
    return outdated(newest.board, projects?.()) ? build() : newest.board;
  };
  return Object.assign(build, { last: (): Board | undefined => newest?.board });
}

function startPing(fanout: ReturnType<typeof createFanout>, pingMs: number): NodeJS.Timeout {
  const ping = setInterval(() => fanout.send([': ping\n\n']), pingMs);
  ping.unref?.();
  return ping;
}

// What a run at work writes, told of apart from the board: see lib/events-run.ts.
function createRunNews(options: EventHubOptions, fanout: ReturnType<typeof createFanout>, board: () => Board | undefined,
  changed: (feature: FeatureRef) => void) {
  const spacer = createSpacer((feature) => fanout.send([frame('detail', feature)]), options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  const look = startLook({
    context: options.context ?? (() => null),
    atWork: options.atWork ?? (() => ''),
    board,
    listening: () => fanout.size() > 0,
    changed: (feature) => {
      spacer.notify(feature);
      changed(feature);
    },
  });
  return {
    // For a change of steps.jsonl only.
    step(change: WatchChange): void {
      const fid = STEPS_PATH.exec(change.relPath)?.[1];
      if (fid !== undefined && fanout.size() > 0) spacer.notify({ project: change.project, fid });
    },
    seed: look.seed,
    close(): void {
      look.stop();
      spacer.clear();
    },
  };
}

export function createEventHub(options: EventHubOptions): EventHub {
  const fanout = createFanout();
  const sent = createSent();
  const stamps = createStamps();
  const needs = createNeedTracker();
  const build = createBuilder(options);
  let joining = 0;
  let closed = false;

  // The flush's own target and every other card that differs and is not waiting for its own debounce.
  const flush = async (target: Target): Promise<void> => {
    if (fanout.size() === 0 && joining === 0) return;
    const board = await build();
    if (closed) return;
    const located = locate(board);
    const pending = debouncer.targets();
    const owed = owedAfter(located, target, pending, board.projects, sent.cards());
    // A card or project that left has no event of its own: the whole board tells of it.
    const gone = sent.gone(board);
    if (gone) sent.replace(board, keysOf(located, pending));
    else sent.advance(board, owed);
    const texts = [
      ...owed.map((o) => o.text),
      ...(gone ? [boardFrame(board)] : []),
      ...stamps.changed(board, target).map((feature) => frame('detail', feature)),
    ];
    const waiting = keysOf(located, pending);
    fanout.send(texts, (client) => needs.news(client, board, waiting));
  };

  const check = async (): Promise<void> => {
    if (fanout.size() === 0) return;
    const board = await build();
    if (closed) return;
    const waiting = keysOf(locate(board), debouncer.targets());
    const differs = sent.differs(board);
    if (differs) sent.replace(board, waiting);
    fanout.send(differs ? [boardFrame(board)] : [], (client) => needs.news(client, board, waiting));
  };

  const debouncer = createDebouncer(options.debounceMs ?? DEFAULT_DEBOUNCE_MS, (target) => {
    flush(target).catch((error: unknown) => console.warn(`events: ${keyOf(target)}: ${(error as Error).message}`));
  });
  const ping = startPing(fanout, options.pingMs ?? DEFAULT_PING_MS);
  // A commit moves the card too, so the board is looked at again.
  const news = createRunNews(options, fanout, build.last, ({ project, fid }) => debouncer.notify({ kind: 'feature', project, fid }));
  const recheck = startRecheck(check);
  // The board does not wait for a lookup of PRs, so its answer is a change of its own.
  const stopAnswers = onLookupAnswer((project) => debouncer.notify({ kind: 'project', project }));

  const addClient = async (client: Writable, known: readonly string[] | null = null): Promise<void> => {
    joining += 1;
    const board = await build().finally(() => {
      joining -= 1;
    });
    // From here to the registration nothing awaits, so no flush can slip between the snapshot and the client.
    if (closed || client.destroyed) return;
    const first = fanout.size() === 0;
    sent.join(board, first);
    stamps.join(board, first);
    for (const text of [boardFrame(board), ...needs.join(client, board, known)]) fanout.write(client, text);
    fanout.add(client);
    if (first) news.seed();
  };

  return {
    addClient,
    notify(change) {
      const target = closed ? null : targetOf(change);
      if (target === null) return;
      // No card shows anything of the saved steps: a run that is quiet or speaks again is told of by the run itself.
      if (STEPS_PATH.test(change.relPath)) return news.step(change);
      debouncer.notify(target);
    },
    clientCount: () => fanout.size(),
    close() {
      closed = true;
      clearInterval(ping);
      clearInterval(recheck);
      stopAnswers();
      debouncer.clear();
      news.close();
      fanout.close();
    },
  };
}
