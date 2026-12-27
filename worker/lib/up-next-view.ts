// What the board and GET /api/queue show of Up next, read from the files each time.
import { unstartable, waitingNow } from './blockers.js';
import { prsWarnings } from './branch-prs.js';
import { READY } from './board-line.js';
import { controlsOf } from './control-view.js';
import type { CardControl } from './control-view.js';
import { readFinished } from './finished-file.js';
import { readProjects } from './projects.js';
import type { Project } from './projects.js';
import { positionsOf, readQueue } from './queue.js';
import type { QueueEntry } from './queue.js';
import { readTrackerItems } from './readers/tracker-local.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { readRuns, readSavedRuns, runKey, unknownKeys, unknownWarnings } from './runs-file.js';
import { DEFAULT_SLOTS, readRunSettings, withoutHome } from './settings.js';
import { freedBuilds, slotHolders } from './slots.js';

const RESUMES = 'Resumes at the next free slot';
const PLAN_WAITS = 'Plan waits for a free slot';

export interface QueueItem {
  readonly project: string;
  readonly fid: string;
  readonly kind: 'build' | 'plan';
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
  // Features that hold a slot although their run has ended, each with why it could not be carried on, if that was tried.
  readonly stopped: ReadonlyMap<string, string | undefined>;
  // Builds of the worker's that have ended and hold no slot.
  readonly freed: ReadonlySet<string>;
  // Builds that are pausing, paused or parked.
  readonly controls: ReadonlyMap<string, CardControl>;
  // Entries that are resumed builds.
  readonly resumes: ReadonlySet<string>;
  // Planning requests that wait, and planning runs that hold a slot.
  readonly planning: ReadonlySet<string>;
  // Features whose last planning run approved its own plan, which was taken back.
  readonly unapproved: ReadonlySet<string>;
  // Features whose last run left programs on that could not be proven to be part of it.
  readonly leftOn: ReadonlyMap<string, readonly string[]>;
  readonly warnings: readonly string[];
}

export const EMPTY_UP_NEXT: UpNextView = {
  slots: { inUse: 0, total: DEFAULT_SLOTS },
  queued: new Map(),
  queuedAt: new Map(),
  reasons: new Map(),
  notes: new Map(),
  starting: new Set(),
  stopped: new Map(),
  freed: new Set(),
  controls: new Map(),
  resumes: new Set(),
  planning: new Set(),
  unapproved: new Set(),
  leftOn: new Map(),
  warnings: [],
};

// The status of a waiting entry: what holds it now, else why its last start failed, else that it is ready.
export function queuedStatus(
  project: Project,
  fid: string,
  items: readonly TrackerItem[],
  { said, resumes, plan }: { readonly said: string | undefined; readonly resumes: boolean; readonly plan: boolean },
): string {
  // A planning request waits for nothing but a slot.
  if (plan) return said ?? PLAN_WAITS;
  return unstartable(fid, items) ?? waitingNow(project, fid, items) ?? said ?? (resumes ? RESUMES : READY);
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
  const saved = readSavedRuns(home);
  const { runs } = saved;
  const projects = readProjects(home);
  const holders = slotHolders(projects, runs, unknownKeys(saved));
  const starting = new Set(runs.filter((r) => r.state === 'running').map((r) => runKey(r.project, r.fid)));
  const { total, warnings } = totalOf(home);
  return {
    slots: { inUse: holders.size, total },
    queued: new Map(items.map((e) => [runKey(e.project, e.fid), positions.get(runKey(e.project, e.fid)) ?? null])),
    queuedAt: new Map(items.flatMap((e) => (e.at === undefined ? [] : [[runKey(e.project, e.fid), e.at] as const]))),
    reasons: said.reasons,
    notes: said.notes,
    starting,
    stopped: new Map([...holders].filter((key) => !starting.has(key)).map((key) => [key, runs.find((r) => runKey(r.project, r.fid) === key)?.why])),
    freed: freedBuilds(projects, runs, holders),
    controls: controlsOf(projects, runs, items, holders),
    resumes: new Set(items.filter((e) => e.resume === true).map((e) => runKey(e.project, e.fid))),
    planning: new Set([
      ...items.filter((e) => e.kind === 'plan').map((e) => runKey(e.project, e.fid)),
      ...runs.filter((r) => r.kind === 'plan' && holders.has(runKey(r.project, r.fid))).map((r) => runKey(r.project, r.fid)),
    ]),
    unapproved: new Set(runs.filter((r) => r.unapproved === true).map((r) => runKey(r.project, r.fid))),
    leftOn: new Map(runs.flatMap((r) => (r.leftOn === undefined || r.leftOn.length === 0 ? [] : [[runKey(r.project, r.fid), r.leftOn] as const]))),
    warnings: [...warnings, ...[problem, saved.problem, readFinished(home).problem].filter((why) => why !== undefined), ...unknownWarnings(saved), ...prsWarnings()],
  };
}

export function queueView(home: string, said: Said): readonly QueueItem[] {
  const { items } = readQueue(home);
  const projects = readProjects(home);
  const positions = positionsOf(items);
  const parked = controlsOf(projects, readRuns(home), items, new Set());
  const itemOf = (entry: QueueEntry): QueueItem => {
    const { project: id, fid } = entry;
    const key = runKey(id, fid);
    const project = projects.find((p) => p.id === id);
    const waiting = (folder: Project): string =>
      (entry.parked === true ? parked.get(key)?.status : undefined) ??
      queuedStatus(folder, fid, readTrackerItems(folder.path), {
        said: said.reasons.get(key), resumes: entry.resume === true, plan: entry.kind === 'plan',
      });
    const reason = project === undefined ? 'Its project is no longer listed' : waiting(project);
    return { project: id, fid, kind: entry.kind === 'plan' ? 'plan' : 'build', position: positions.get(key) ?? null, reason };
  };
  return items.map(itemOf);
}
