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
// The synthetic change: "everything under tasks/ may have changed". Sent for every watched project a while after the set of
// armed watchers changes, and at once for one whose tasks/ has just come (back) or that is re-armed after an error.
export const TASKS_ROOT_PATH = 'tasks/';
// macOS does not say when a watch is live, and arming or closing one rebuilds the stream that all watches share, so a
// change made just then is never reported. After either, every watched project is refreshed, this long afterwards.
// Except after a repeated re-arm of a watch that keeps failing, which would go on without end. The recovered project's
// own refresh still goes out at once on each re-arm and builds the whole board, so the clients get what every project
// changed up to then; what is changed just after it, or another project's plan copy, can wait for a later change.
export const CATCH_UP_MS: readonly number[] = [250, 1000, 5000];

export interface WatchOptions {
  // Called with each warning; default console.warn. A failure that is not "tasks/ is missing" warns once per project until it is watched again.
  readonly onWarning?: (message: string) => void;
  // When, after a watch is armed or closed, the refreshes follow; default CATCH_UP_MS. Tests of the OS watch give [].
  readonly catchUpMs?: readonly number[];
}

interface Entry {
  watcher: fs.FSWatcher | null;
  retry: NodeJS.Timeout | null;
  warned: boolean;
  // The wait before the next re-arm after an error, how many errors since a healthy watcher, and when the current
  // watcher was armed.
  backoff: number;
  failures: number;
  armedAt: number;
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

  let catchUps: readonly NodeJS.Timeout[] = [];
  const cancelCatchUps = (): void => {
    for (const timer of catchUps) clearTimeout(timer);
    catchUps = [];
  };
  const refreshAll = (): void => {
    for (const [id, entry] of entries) {
      if (entry.watcher !== null) emit({ project: id, relPath: TASKS_ROOT_PATH });
    }
  };
  // One pending set, started over each time, and none while nothing is watched.
  const catchUp = (): void => {
    cancelCatchUps();
    if (![...entries.values()].some((entry) => entry.watcher !== null)) return;
    catchUps = (options.catchUpMs ?? CATCH_UP_MS).map((ms) => {
      const timer = setTimeout(refreshAll, ms);
      timer.unref();
      return timer;
    });
  };

  const stop = (entry: Entry): void => {
    if (entry.retry !== null) clearInterval(entry.retry);
    entry.retry = null;
    entry.watcher?.close();
    entry.watcher = null;
  };

  // Starts the watcher, or a retry loop while tasks/ cannot be watched; both are dropped when the entry leaves the map.
  // `recovered`: tasks/ was watched before or is being retried, so the listeners are told to refresh once it is armed.
  // Not left to the later refreshes: a watcher that errors again before they fire would be skipped each time.
  const start = (project: Project, entry: Entry, recovered: boolean, again = false): void => {
    const live = () => entries.get(project.id) === entry;
    const tasksDir = path.join(project.path, 'tasks');
    const lost = (): void => {
      stop(entry);
      catchUp();
      if (live()) start(project, entry, true);
    };
    // The watcher errored: re-arm after a growing wait, so one that fails at once cannot spin.
    const failed = (): void => {
      stop(entry);
      if (!live()) return;
      if (Date.now() - entry.armedAt > HEALTHY_MS) {
        entry.backoff = REARM_START_MS;
        entry.failures = 0;
      }
      entry.failures += 1;
      // A watcher that keeps failing is refreshed for after its first re-arm only, not without end.
      const again = entry.failures > 1;
      const wait = entry.backoff;
      entry.backoff = Math.min(wait * 2, REARM_MAX_MS);
      entry.retry = setTimeout(() => {
        entry.retry = null;
        if (live()) start(project, entry, true, again);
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
        if (!again) catchUp();
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !entry.warned) {
          entry.warned = true;
          warn(`watch: ${project.id}: ${(error as Error).message}`);
        }
        return false;
      }
    };
    const armed = (): void => {
      if (recovered) emit({ project: project.id, relPath: TASKS_ROOT_PATH });
    };
    if (tryWatch()) return armed();
    recovered = true;
    entry.retry = setInterval(() => {
      if (!tryWatch()) return;
      if (entry.retry !== null) clearInterval(entry.retry);
      entry.retry = null;
      armed();
    }, RETRY_MS);
    entry.retry.unref();
  };

  const add = (project: Project): void => {
    if (entries.has(project.id)) return;
    const entry: Entry = { watcher: null, retry: null, warned: false, backoff: REARM_START_MS, failures: 0, armedAt: 0 };
    entries.set(project.id, entry);
    start(project, entry, false);
  };

  const remove = (id: string): void => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    entries.delete(id);
    stop(entry);
    catchUp();
  };

  for (const project of projects) add(project);
  return {
    add,
    remove,
    close: () => {
      for (const id of [...entries.keys()]) remove(id);
      cancelCatchUps();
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
