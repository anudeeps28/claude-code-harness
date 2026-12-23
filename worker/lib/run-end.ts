// What a run that the worker ended is saved as, once every process of it has been seen gone.
import { gitLocks } from './git-locks.js';
import type { Project } from './projects.js';
import { parkInQueue } from './queue.js';
import { readRuns, updateRun } from './runs-file.js';
import type { RunEntry } from './runs-file.js';
import { gateReached, nothingLeft } from './slots.js';

// The saved entry of the same run as `of`, if it is still there.
export function savedRun(home: string, of: RunEntry): RunEntry | undefined {
  return readRuns(home).find((r) => r.project === of.project && r.fid === of.fid && r.run === of.run && r.pid === of.pid);
}

// Writes the parked entry first: a crash before the run is saved as parked leaves it to be found at the next start.
function parked(home: string, entry: RunEntry): boolean {
  try {
    parkInQueue(home, entry);
    return true;
  } catch (error) {
    console.warn(`runs: ${entry.fid} could not be parked and is paused: ${(error as Error).message}`);
    return false;
  }
}

// What is added to the saved entry of a planning run that ends with its gate shown.
export const reachedOf = (project: Project | undefined, { kind, fid }: RunEntry): Partial<RunEntry> =>
  kind === 'plan' && project !== undefined && gateReached(project, fid) ? { reached: true } : {};

// A run that has opened its PR or finished is neither paused nor parked, and nor is a planning run at its gate. Any other is parked when that was asked for,
// else paused: also one that a stop or a crash of the worker ended.
export async function settleEnded(home: string, project: Project | undefined, of: RunEntry): Promise<void> {
  const reached = reachedOf(project, of);
  const over = reached.reached === true || (project !== undefined && of.kind !== 'plan' && nothingLeft(project, of.fid));
  const locks = over || project === undefined ? [] : await gitLocks(project, of.fid);
  // Read after the wait: a control may have been pressed meanwhile.
  const now = savedRun(home, of);
  if (now?.state !== 'running') return;
  const control = over ? undefined : now.control === 'parking' && parked(home, now) ? 'parked' : 'paused';
  updateRun(home, now, { ...reached, state: 'ended', control, locks: locks.length > 0 ? locks : undefined, finishing: undefined, left: undefined });
}
