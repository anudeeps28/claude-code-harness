// Watches every registered project's whole tasks/ folder and reports each change.
import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './projects.js';

export interface WatchChange {
  // The project id.
  readonly project: string;
  // Relative to the project folder, always with `/` separators, e.g. tasks/features/F1/feature-state.md.
  readonly relPath: string;
}

export type WatchListener = (change: WatchChange) => void;

// Whether a change can be one of this Feature's files; `tasks/` alone stands for any of them.
export const touchesFeature = (relPath: string, fid: string): boolean =>
  relPath === 'tasks/' || relPath.startsWith(`tasks/features/${fid}/`);

export interface ProjectWatcher {
  add(project: Project): void;
  remove(id: string): void;
  close(): void;
  // Another listener for every change (S20 subscribes for plan.md); returns its unsubscribe.
  subscribe(listener: WatchListener): () => void;
}

const RETRY_MS = 1000;
// After a watcher errors it is re-armed after this long, doubling on each further error up to the cap.
export const REARM_START_MS = 250;
export const REARM_MAX_MS = 30000;
// A watcher that ran this long without an error was healthy: the next error starts the back-off over.
export const HEALTHY_MS = 60000;
// The synthetic change: "everything under tasks/ may have changed". Sent for every watched project shortly after the set of
// armed watchers changes, so also for one whose tasks/ has just come (back), and at once for one re-armed after an error.
export const TASKS_ROOT_PATH = 'tasks/';
// On macOS all recursive watchers of a process share one system stream, and arming one (closing one may too) can lose a
// change made just after, in any watched folder. This long after the last such change of the set, each is sent again.
const REFRESH_MS = 250;

export interface WatchOptions {
  // Called with each warning; default console.warn. A failure that is not "tasks/ is missing" warns once per project until it is watched again.
  readonly onWarning?: (message: string) => void;
}

interface Entry {
  watcher: fs.FSWatcher | null;
  retry: NodeJS.Timeout | null;
  warned: boolean;
  // The wait before the next re-arm after an error, and when the current watcher was armed.
  backoff: number;
  armedAt: number;
  // The watcher errored and has not been re-armed since: its project is owed a change as soon as it is.
  errored: boolean;
}

function toRelPath(filename: string): string {
  return `tasks/${filename.replace(/\\/g, '/')}`;
}

export function watchProjects(projects: readonly Project[], onChange: WatchListener, options: WatchOptions = {}): ProjectWatcher {
  const entries = new Map<string, Entry>();
  const listeners = new Set<WatchListener>([onChange]);
  const warn = options.onWarning ?? ((message: string) => console.warn(message));

  const emit = (change: WatchChange): void => {
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch (error) {
        warn(`watch: a listener failed: ${(error as Error).message}`);
      }
    }
  };

  let refresh: NodeJS.Timeout | null = null;
  // Called when a watcher is armed or closed: one pending refresh, restarted each time, and none while nothing is watched.
  const watchersChanged = (): void => {
    if (refresh !== null) clearTimeout(refresh);
    refresh = null;
    if (![...entries.values()].some((entry) => entry.watcher !== null)) return;
    refresh = setTimeout(() => {
      refresh = null;
      for (const [id, entry] of entries) if (entry.watcher !== null) emit({ project: id, relPath: TASKS_ROOT_PATH });
    }, REFRESH_MS);
    refresh.unref();
  };

  const stop = (entry: Entry): void => {
    if (entry.retry !== null) clearInterval(entry.retry);
    entry.retry = null;
    if (entry.watcher === null) return;
    entry.watcher.close();
    entry.watcher = null;
    watchersChanged();
  };

  // Starts the watcher, or a retry loop while tasks/ cannot be watched; both are dropped when the entry leaves the map.
  const start = (project: Project, entry: Entry): void => {
    const live = () => entries.get(project.id) === entry;
    const tasksDir = path.join(project.path, 'tasks');
    const lost = (): void => {
      stop(entry);
      if (live()) start(project, entry);
    };
    // The watcher errored: re-arm after a growing wait, so one that fails at once cannot spin.
    const failed = (): void => {
      stop(entry);
      if (!live()) return;
      entry.errored = true;
      if (Date.now() - entry.armedAt > HEALTHY_MS) entry.backoff = REARM_START_MS;
      const wait = entry.backoff;
      entry.backoff = Math.min(wait * 2, REARM_MAX_MS);
      entry.retry = setTimeout(() => {
        entry.retry = null;
        if (live()) start(project, entry);
      }, wait);
      entry.retry.unref();
    };
    const tryWatch = (): boolean => {
      if (!live()) return true;
      try {
        // fs.watch accepts a plain file on some platforms (inotify) and its recursive mode on Linux can swallow
        // an unwatchable path, so check on every OS that tasks/ is a folder: a missing one is ENOENT (quiet, retried).
        if (!fs.statSync(tasksDir).isDirectory()) {
          throw Object.assign(new Error(`ENOTDIR: not a directory, watch '${tasksDir}'`), { code: 'ENOTDIR' });
        }
        const watcher = fs.watch(tasksDir, { recursive: true }, (event, filename) => {
          if (!live()) return;
          // Linux gives no error when the watched folder itself goes away: a rename event is the cue to look.
          if (event === 'rename' && !fs.existsSync(tasksDir)) return lost();
          if (filename) emit({ project: project.id, relPath: toRelPath(String(filename)) });
        });
        watcher.on('error', (error) => {
          warn(`watch: ${project.id}: ${error.message}`);
          failed();
        });
        entry.watcher = watcher;
        entry.armedAt = Date.now();
        entry.warned = false;
        watchersChanged();
        // Not left to the refresh: a watcher that errors again before it fires would be skipped each time.
        if (entry.errored) {
          entry.errored = false;
          emit({ project: project.id, relPath: TASKS_ROOT_PATH });
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !entry.warned) {
          entry.warned = true;
          warn(`watch: ${project.id}: ${(error as Error).message}`);
        }
        return false;
      }
    };
    if (tryWatch()) return;
    entry.retry = setInterval(() => {
      if (!tryWatch()) return;
      if (entry.retry !== null) clearInterval(entry.retry);
      entry.retry = null;
    }, RETRY_MS);
    entry.retry.unref();
  };

  const add = (project: Project): void => {
    if (entries.has(project.id)) return;
    const entry: Entry = { watcher: null, retry: null, warned: false, backoff: REARM_START_MS, armedAt: 0, errored: false };
    entries.set(project.id, entry);
    start(project, entry);
  };

  const remove = (id: string): void => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    entries.delete(id);
    stop(entry);
  };

  for (const project of projects) add(project);
  return {
    add,
    remove,
    close: () => {
      for (const id of [...entries.keys()]) remove(id);
      listeners.clear();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
