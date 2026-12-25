// Which of the worker's runs hold a slot: until the run has ended with its PR open (and no suite left to CI) or its work
// finished or its Feature merged, was parked, or, for a planning run, reached its gate.
import { loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { claimedSince, readClaim } from './claim.js';
import type { Project } from './projects.js';
import { isMerged, lastProof, peekProof, readingsOnce } from './proof.js';
import type { Readings } from './proof.js';
import { readTrackerItems } from './readers/tracker-local.js';
import { lastRunEvent } from './readers/progress-log.js';
import { runKey, unknownKeys } from './runs-file.js';
import type { RunEntry, SavedRuns } from './runs-file.js';

// A run whose PR leaves a suite to CI goes on after it opens, and logs `run-finished` once CI owes nothing.
const leftToCi = (facts: FeatureFacts): boolean => facts.state.header['ci-owed'] !== undefined;

// Whether the Feature's own log says there is nothing left to do.
export function featureOver(project: Project, fid: string): boolean {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts === null) return false;
  const last = lastRunEvent(facts.log);
  return last === 'run-finished' || (last === 'pr-opened' && !leftToCi(facts));
}

// Whether the Feature is over, or once was, also when the run was carried on after it.
export function nothingLeft(project: Project, fid: string): boolean {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts === null) return false;
  const logged = (event: string): boolean => facts.log.some((line) => line.event === event);
  return featureOver(project, fid) || (logged('pr-opened') && (!leftToCi(facts) || logged('run-finished')));
}

// Whether the plan gate has been shown, or the plan already approved.
export function gateReached(project: Project, fid: string): boolean {
  const header = loadFeature(project.path, project.id, fid).value?.state.header;
  return header?.['gate-shown'] === 'yes' || header?.['plan-approved'] === 'yes';
}

// A planning run that has not made the Feature's folder yet has its task file to show for it.
const known = (project: Project, { fid, kind }: RunEntry): boolean =>
  loadFeature(project.path, project.id, fid).value !== null || (kind === 'plan' && readTrackerItems(project.path).some((i) => i.id === fid));

// Whether git and the code platform have proven it merged, the last time they were looked at.
function provenMerged(project: Project, fid: string): boolean {
  const proof = lastProof(project, fid);
  return proof !== undefined && isMerged(proof);
}

// Looks at the Feature of each ended build, so that one merged since gives its slot back.
export async function proveEnded(projects: readonly Project[], runs: readonly RunEntry[], readings: Readings = readingsOnce()): Promise<void> {
  await Promise.all(runs.map(async (entry) => {
    const project = projects.find((p) => p.id === entry.project);
    if (project === undefined || entry.state === 'running' || entry.kind === 'plan' || entry.control === 'parked') return;
    const facts = loadFeature(project.path, project.id, entry.fid).value;
    if (facts?.hasState === true) await peekProof(project, facts, readings(project));
  }));
}

function holdsSlot(projects: readonly Project[], entry: RunEntry): boolean {
  if (entry.state === 'running') return true;
  if (entry.control === 'parked') return false;
  const project = projects.find((p) => p.id === entry.project);
  if (project === undefined) return false;
  if (!known(project, entry)) return false;
  // A Feature that another session has claimed since is no longer the worker's.
  const claim = readClaim(project.path, entry.fid);
  if (claim !== null && claimedSince(claim, entry)) return false;
  // A planning run holds its slot until it has reached the gate; a plan that waits there holds none.
  if (entry.kind === 'plan') return entry.reached !== true && !gateReached(project, entry.fid);
  return !provenMerged(project, entry.fid) && !nothingLeft(project, entry.fid);
}

// `<project>/<fid>` of every Feature that holds a slot. `unknown` are those of the entries of runs.json that this version
// does not understand: each counts.
export function slotHolders(projects: readonly Project[], runs: readonly RunEntry[], unknown: readonly string[] = []): ReadonlySet<string> {
  return new Set([...unknown, ...runs.filter((entry) => holdsSlot(projects, entry)).map((entry) => runKey(entry.project, entry.fid))]);
}

// A Feature that holds a slot already is started again in its own.
export function hasRoom(projects: readonly Project[], saved: SavedRuns, key: string, total: number): boolean {
  const holders = slotHolders(projects, saved.runs, unknownKeys(saved));
  return holders.has(key) || holders.size < total;
}
