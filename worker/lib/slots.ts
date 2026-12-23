// Which of the worker's runs hold a slot: until the run has ended with its PR open or its work finished.
import { loadFeature } from './board-files.js';
import { claimedSince, readClaim } from './claim.js';
import type { Project } from './projects.js';
import { lastRunEvent } from './readers/progress-log.js';
import { runKey } from './runs-file.js';
import type { RunEntry } from './runs-file.js';

// Whether the Feature's own log says there is nothing left to build.
export function featureOver(project: Project, fid: string): boolean {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts === null) return false;
  const last = lastRunEvent(facts.log);
  return last === 'pr-opened' || last === 'run-finished';
}

// Whether the Feature is over, or has had its PR opened, also when the run was carried on after it.
export function nothingLeft(project: Project, fid: string): boolean {
  const log = loadFeature(project.path, project.id, fid).value?.log ?? [];
  return featureOver(project, fid) || log.some((line) => line.event === 'pr-opened');
}

function holdsSlot(projects: readonly Project[], entry: RunEntry): boolean {
  if (entry.state === 'running') return true;
  if (entry.control === 'parked') return false;
  const project = projects.find((p) => p.id === entry.project);
  if (project === undefined) return false;
  if (loadFeature(project.path, project.id, entry.fid).value === null) return false;
  // A Feature that another session has claimed since is no longer the worker's.
  const claim = readClaim(project.path, entry.fid);
  if (claim !== null && claimedSince(claim, entry)) return false;
  return !nothingLeft(project, entry.fid);
}

// `<project>/<fid>` of every Feature that holds a slot.
export function slotHolders(projects: readonly Project[], runs: readonly RunEntry[]): ReadonlySet<string> {
  return new Set(runs.filter((entry) => holdsSlot(projects, entry)).map((entry) => runKey(entry.project, entry.fid)));
}

// A Feature that holds a slot already is started again in its own.
export function hasRoom(projects: readonly Project[], runs: readonly RunEntry[], key: string, total: number): boolean {
  const holders = slotHolders(projects, runs);
  return holders.has(key) || holders.size < total;
}
