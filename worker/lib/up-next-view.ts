// What the board and GET /api/queue show of Up next, read from the files each time.
import { unstartable, waitingNow } from './blockers.js';
import { readProjects } from './projects.js';
import type { Project } from './projects.js';
import { positionsOf, readQueue } from './queue.js';
import type { QueueEntry } from './queue.js';
import { readTrackerItems } from './readers/tracker-local.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { readRuns, runKey } from './runs-file.js';
import { DEFAULT_SLOTS, readRunSettings, withoutHome } from './settings.js';
import { slotHolders } from './slots.js';

export const READY = 'Ready · starts at the next free slot';
const PARKED = 'Parked';

export interface QueueItem {
  readonly project: string;
  readonly fid: string;
  readonly position: number | null;
  readonly reason: string;
}

// What the scheduler alone knows, by `<project>/<fid>`.
export interface Said {
  // Why the last start of a waiting Feature did not happen.
  reasons: ReadonlyMap<string, string>;
  // What to say about a build that was started.
  notes: ReadonlyMap<string, string>;
}

export interface UpNextView {
  readonly slots: { readonly inUse: number; readonly total: number };
  // Every entry of the queue, the parked ones with a null number.
  readonly queued: ReadonlyMap<string, number | null>;
  // When each entry was added (ms), for those that say.
  readonly queuedAt: ReadonlyMap<string, number>;
  readonly reasons: ReadonlyMap<string, string>;
  readonly notes: ReadonlyMap<string, string>;
  // Features whose program is on.
  readonly starting: ReadonlySet<string>;
  // Features that hold a slot although their run has ended.
  readonly stopped: ReadonlySet<string>;
  readonly warnings: readonly string[];
}

export const EMPTY_UP_NEXT: UpNextView = {
  slots: { inUse: 0, total: DEFAULT_SLOTS },
  queued: new Map(),
  queuedAt: new Map(),
  reasons: new Map(),
  notes: new Map(),
  starting: new Set(),
  stopped: new Set(),
  warnings: [],
};

// The status of a waiting entry: what holds it now, else why its last start failed, else that it is ready.
export function queuedStatus(project: Project, fid: string, items: readonly TrackerItem[], said: string | undefined, parked: boolean): string {
  if (parked) return PARKED;
  return unstartable(fid, items) ?? waitingNow(project, fid, items) ?? said ?? READY;
}

function totalOf(home: string): { total: number; warnings: readonly string[] } {
  try {
    return { total: readRunSettings(home).slots, warnings: [] };
  } catch (error) {
    return { total: DEFAULT_SLOTS, warnings: [withoutHome(home, (error as Error).message)] };
  }
}

export function upNextView(home: string, said: Said): UpNextView {
  const { items, problem } = readQueue(home);
  const positions = positionsOf(items);
  const runs = readRuns(home);
  const holders = slotHolders(readProjects(home), runs);
  const starting = new Set(runs.filter((r) => r.state === 'running').map((r) => runKey(r.project, r.fid)));
  const { total, warnings } = totalOf(home);
  return {
    slots: { inUse: holders.size, total },
    queued: new Map(items.map((e) => [runKey(e.project, e.fid), positions.get(runKey(e.project, e.fid)) ?? null])),
    queuedAt: new Map(items.flatMap((e) => (e.at === undefined ? [] : [[runKey(e.project, e.fid), e.at] as const]))),
    reasons: said.reasons,
    notes: said.notes,
    starting,
    stopped: new Set([...holders].filter((key) => !starting.has(key))),
    warnings: [...warnings, ...(problem === undefined ? [] : [problem])],
  };
}

export function queueView(home: string, said: Said): readonly QueueItem[] {
  const { items } = readQueue(home);
  const projects = readProjects(home);
  const positions = positionsOf(items);
  const itemOf = (entry: QueueEntry): QueueItem => {
    const { project: id, fid } = entry;
    const key = runKey(id, fid);
    const project = projects.find((p) => p.id === id);
    const reason = project === undefined
      ? 'Its project is no longer listed'
      : queuedStatus(project, fid, readTrackerItems(project.path), said.reasons.get(key), entry.parked === true);
    return { project: id, fid, position: positions.get(key) ?? null, reason };
  };
  return items.map(itemOf);
}
