// Runs syncPlanVersions on start and when a Feature's plan.md or feature-state.md changes.
import { featureFolders } from './board-files.js';
import type { Project } from './projects.js';
import { syncPlanVersions } from './plan-versions.js';
import type { ProjectWatcher } from './watch.js';
import { TASKS_ROOT_PATH } from './watch.js';

const DEBOUNCE_MS = 200;
const WATCHED_FILE = /^tasks\/features\/([^/]+)\/(plan|feature-state)\.md$/;

function report(where: string, error: unknown): void {
  console.warn(`plan versions: ${where}: ${(error as Error).message}`);
}

// Every Feature of one project, one after another.
export async function syncProject(project: Project): Promise<void> {
  for (const fid of featureFolders(project.path)) {
    try {
      await syncPlanVersions(project.path, fid);
    } catch (error) {
      report(`${project.id}/${fid}`, error);
    }
  }
}

// Subscribes to the watcher; a burst of changes to one file is one sync. Returns the stop function.
export function hookPlanSync(watcher: ProjectWatcher, projects: () => readonly Project[]): () => void {
  const timers = new Map<string, NodeJS.Timeout>();
  const later = (key: string, work: () => Promise<void>): void => {
    clearTimeout(timers.get(key));
    const timer = setTimeout(() => {
      timers.delete(key);
      work().catch((error: unknown) => report(key, error));
    }, DEBOUNCE_MS);
    timer.unref();
    timers.set(key, timer);
  };
  const unsubscribe = watcher.subscribe((change) => {
    const project = projects().find((p) => p.id === change.project);
    if (project === undefined) return;
    if (change.relPath === TASKS_ROOT_PATH) return later(project.id, () => syncProject(project));
    const hit = change.relPath.match(WATCHED_FILE);
    if (hit !== null) later(`${project.id}/${hit[1]}`, async () => void (await syncPlanVersions(project.path, hit[1] as string)));
  });
  return () => {
    unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}
