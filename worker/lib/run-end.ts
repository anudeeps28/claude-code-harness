// What a run that the worker ended is saved as, once every process of it has been seen gone.
import { loadFeature } from './board-files.js';
import { claimedSince, readClaim } from './claim.js';
import { gitLocks } from './git-locks.js';
import { unapprove } from './implement-scripts.js';
import type { Project } from './projects.js';
import { lastProof, peekProof } from './proof.js';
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

// Whether another session has claimed the Feature since the run started, as a terminal's /implement always does.
function takenOver(project: Project, entry: RunEntry): boolean {
  const claim = readClaim(project.path, entry.fid);
  return claim !== null && claimedSince(claim, entry);
}

// Only a person approves. The worker takes no approval while a planning run is on, so one that is there as it ends was
// made by the run itself, or in a terminal meanwhile, and is taken back before the run is saved as ended; the approval of
// a Feature that has been taken over since stays. It throws when that cannot be done: the run then stays saved as
// running, and nothing of the Feature is approved or started.
async function takeBackApproval(home: string, project: Project, entry: RunEntry): Promise<void> {
  const { value, warnings } = loadFeature(project.path, project.id, entry.fid);
  if (value === null && warnings.length > 0) throw new Error(`the files of ${entry.fid} cannot be read`);
  if (value?.state.header['plan-approved'] !== 'yes' || takenOver(project, entry)) return;
  // Saved first, so that the card says it also after a crash in between.
  updateRun(home, entry, { unapproved: true });
  await unapprove(project, entry.fid);
}

// Settles the plan of a planning run that has ended: an approval made during it is taken back, and it throws when that
// fails. It gives what is added to the saved entry of a planning run that ends with its gate shown.
export async function settlePlan(home: string, project: Project | undefined, entry: RunEntry): Promise<Partial<RunEntry>> {
  if (entry.kind !== 'plan' || project === undefined) return {};
  await takeBackApproval(home, project, entry);
  return gateReached(project, entry.fid) ? { reached: true } : {};
}

// Which lines of the log still count goes by what was proven of the Feature's PRs, and a worker that has just started
// has proven nothing yet.
async function readProof(project: Project, fid: string): Promise<void> {
  if (lastProof(project, fid) !== undefined) return;
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts !== null) await peekProof(project, facts);
}

// A run that has opened its PR or finished is neither paused nor parked, and nor is a planning run at its gate. Any other is parked when that was asked for,
// else paused: also one that a stop or a crash of the worker ended. `leftOn`: as `Ended` in lib/spawn.ts gives it.
export async function settleEnded(home: string, project: Project | undefined, of: RunEntry, leftOn: readonly string[]): Promise<void> {
  if (savedRun(home, of)?.state !== 'running') return;
  const reached = await settlePlan(home, project, of);
  if (project !== undefined && of.kind !== 'plan') await readProof(project, of.fid);
  const over = reached.reached === true || (project !== undefined && of.kind !== 'plan' && nothingLeft(project, of.fid, of.startedBy));
  const locks = over || project === undefined ? [] : await gitLocks(project, of.fid);
  // Read after the wait: a control may have been pressed meanwhile.
  const now = savedRun(home, of);
  if (now?.state !== 'running') return;
  const control = over ? undefined : now.control === 'parking' && parked(home, now) ? 'parked' : 'paused';
  const found = { locks: locks.length > 0 ? locks : undefined, leftOn: leftOn.length > 0 ? leftOn : undefined };
  updateRun(home, now, { ...reached, ...found, state: 'ended', control, finishing: undefined, left: undefined });
}
