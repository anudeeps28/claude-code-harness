// Which of the worker's runs hold a slot: until the run has ended with its PR open (and no suite left to CI) or its work
// finished or its Feature merged, was parked, or, for a planning run, reached its gate.
import { loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { claimedSince, readClaim } from './claim.js';
import type { Project } from './projects.js';
import { isClosed, isMerged, lastProof, peekProof, readingsOnce } from './proof.js';
import type { Proof, Readings } from './proof.js';
import { readTrackerItems } from './readers/tracker-local.js';
import { carriedOn, currentLog, lastRunEvent, prNumberOf } from './readers/progress-log.js';
import type { ProgressLine } from './readers/progress-log.js';
import { runKey, unknownKeys, updateRun } from './runs-file.js';
import type { RunEntry, SavedRuns } from './runs-file.js';

// A run whose PR leaves a suite to CI goes on after it opens, and logs `run-finished` once CI owes nothing.
const leftToCi = (facts: FeatureFacts): boolean => facts.state.header['ci-owed'] !== undefined;
const logged = (facts: FeatureFacts, event: string): boolean => facts.log.some((line) => line.event === event);
// Whether CI owes its PR nothing.
const ciPaid = (facts: FeatureFacts): boolean => !leftToCi(facts) || logged(facts, 'run-finished');

// Whether the PR this line names is known to be closed without a merge.
function namesClosed(proof: Proof, { detail }: ProgressLine): boolean {
  const number = prNumberOf(detail);
  return number === undefined ? isClosed(proof) : proof.closed?.includes(Number(number)) === true;
}

// The Feature's files as they count for the run that began at `began` (ms): without a PR or finish from before work
// still to do or done since, and without the PR of an earlier run, and the finish after it, once that PR is known to be
// closed without a merge. The log's times are in whole seconds.
function factsOf(project: Project, fid: string, began: number | undefined): FeatureFacts | null {
  const read = loadFeature(project.path, project.id, fid).value;
  const facts = read === null ? null : { ...read, log: currentLog(read) };
  const proof = lastProof(project, fid);
  if (facts === null || proof === undefined || began === undefined) return facts;
  const from = Math.floor(began / 1000) * 1000;
  const stale = (line: ProgressLine, at: number): boolean => {
    if ((line.event !== 'pr-opened' && line.event !== 'run-finished') || !(Date.parse(line.ts) < from)) return false;
    const opened = facts.log.slice(0, at + 1).filter((l) => l.event === 'pr-opened').at(-1);
    return opened !== undefined && namesClosed(proof, opened);
  };
  return { ...facts, log: facts.log.filter((line, at) => !stale(line, at)) };
}

// Whether the Feature's own log says there is nothing left to do. `began`: when the run it is asked for did (ms).
export function featureOver(project: Project, fid: string, began?: number): boolean {
  const facts = factsOf(project, fid, began);
  if (facts === null) return false;
  const last = lastRunEvent(facts.log);
  return last === 'run-finished' || (last === 'pr-opened' && !leftToCi(facts));
}

// Whether the Feature is over, or once was, also when the run was carried on after it.
export function nothingLeft(project: Project, fid: string, began?: number): boolean {
  const facts = factsOf(project, fid, began);
  if (facts === null) return false;
  return featureOver(project, fid, began) || (logged(facts, 'pr-opened') && ciPaid(facts));
}

// Whether the plan gate has been shown, or the plan already approved.
export function gateReached(project: Project, fid: string): boolean {
  const header = loadFeature(project.path, project.id, fid).value?.state.header;
  return header?.['gate-shown'] === 'yes' || header?.['plan-approved'] === 'yes';
}

// A planning run that has not made the Feature's folder yet has its task file to show for it.
const known = (project: Project, { fid, kind }: RunEntry): boolean =>
  loadFeature(project.path, project.id, fid).value !== null || (kind === 'plan' && readTrackerItems(project.path).some((i) => i.id === fid));

// Whether git and the code platform have proven it merged, or with its PR open and nothing owed by CI, the last time they
// were looked at. An open PR they show counts as the log's line of it does, but only for a build that has ended: one that
// the person paused or stopped, or that stopped at a question or a stuck story, is to be carried on.
function provenShipped(project: Project, entry: RunEntry): boolean {
  const proof = lastProof(project, entry.fid);
  if (proof === undefined) return false;
  if (isMerged(proof)) return true;
  if (proof.openPr === null || entry.control !== undefined || entry.asks === true) return false;
  // An open PR from before a story still to be built is no end of it.
  const read = loadFeature(project.path, project.id, entry.fid).value;
  if (read !== null && carriedOn(read)) return false;
  const facts = factsOf(project, entry.fid, entry.startedBy);
  return facts !== null && ciPaid(facts);
}

// Whether an ended build is over: the one answer for its slot, its controls and its answers.
const isOver = (project: Project, entry: RunEntry): boolean =>
  provenShipped(project, entry) || nothingLeft(project, entry.fid, entry.startedBy);

interface Unsaved {
  readonly home: string;
  readonly entry: RunEntry;
}

// The runs of this worker's homes whose freed slot could not be saved yet, by run.
let unsaved: ReadonlyMap<string, Unsaved> = new Map();

const runOf = ({ project, fid, run, pid, startedBy }: RunEntry): string => [project, fid, run, pid, startedBy].join('/');
const isFreed = (entry: RunEntry): boolean => entry.freed === true || unsaved.has(runOf(entry));

// Saved with the run, so that the slot stays free whatever becomes of the PR, also after a restart. One that cannot be
// saved is remembered, and said once.
function markFreed(home: string, entry: RunEntry): void {
  try {
    updateRun(home, entry, { freed: true });
  } catch (error) {
    unsaved = new Map([...unsaved, [runOf(entry), { home, entry }]]);
    console.error(`slots: ${entry.project}/${entry.fid}: its freed slot could not be saved: ${(error as Error).message}`);
  }
}

// Tries again to save the freed slots that could not be.
export function saveFreed(home: string): void {
  for (const [key, { home: of, entry }] of unsaved) {
    if (of !== home) continue;
    try {
      updateRun(home, entry, { freed: true });
      unsaved = new Map([...unsaved].filter(([other]) => other !== key));
    } catch {
      // Said when it first failed; the next pass tries again.
    }
  }
}

// Looks at the Feature of each ended build that may hold a slot, so that one merged since, or with its PR open, gives it
// back.
export async function proveEnded(
  home: string, projects: readonly Project[], runs: readonly RunEntry[], readings: Readings = readingsOnce(),
): Promise<void> {
  await Promise.all(runs.map(async (entry) => {
    const project = projects.find((p) => p.id === entry.project);
    if (project === undefined || entry.state === 'running' || entry.kind === 'plan' || entry.control === 'parked' || isFreed(entry)) return;
    const facts = loadFeature(project.path, project.id, entry.fid).value;
    if (facts?.hasState !== true) return;
    const proof = await peekProof(project, facts, readings(project));
    // Only on proof: the log's word alone may turn out to be of a closed PR. Another look may have marked it meanwhile.
    if ((isMerged(proof) || proof.openPr !== null) && !isFreed(entry) && isOver(project, entry)) markFreed(home, entry);
  }));
}

function holdsSlot(projects: readonly Project[], entry: RunEntry): boolean {
  if (entry.state === 'running') return true;
  if (entry.control === 'parked' || isFreed(entry)) return false;
  const project = projects.find((p) => p.id === entry.project);
  if (project === undefined) return false;
  if (!known(project, entry)) return false;
  // A Feature that another session has claimed since is no longer the worker's.
  const claim = readClaim(project.path, entry.fid);
  if (claim !== null && claimedSince(claim, entry)) return false;
  // A planning run holds its slot until it has reached the gate; a plan that waits there holds none.
  if (entry.kind === 'plan') return entry.reached !== true && !gateReached(project, entry.fid);
  return !isOver(project, entry);
}

// `<project>/<fid>` of every Feature that holds a slot. `unknown` are those of the entries of runs.json that this version
// does not understand: each counts.
export function slotHolders(projects: readonly Project[], runs: readonly RunEntry[], unknown: readonly string[] = []): ReadonlySet<string> {
  return new Set([...unknown, ...runs.filter((entry) => holdsSlot(projects, entry)).map((entry) => runKey(entry.project, entry.fid))]);
}

// `<project>/<fid>` of every build of the worker's that has ended and gave its slot back, unless another session has
// claimed the Feature since. `holders`: those that hold one.
export function freedBuilds(projects: readonly Project[], runs: readonly RunEntry[], holders: ReadonlySet<string>): ReadonlySet<string> {
  const freed = runs.filter((entry) => {
    const project = projects.find((p) => p.id === entry.project);
    if (project === undefined || entry.state === 'running' || entry.kind === 'plan') return false;
    const claim = readClaim(project.path, entry.fid);
    return !holders.has(runKey(entry.project, entry.fid)) && (claim === null || !claimedSince(claim, entry));
  });
  return new Set(freed.map((entry) => runKey(entry.project, entry.fid)));
}

// A Feature that holds a slot already is started again in its own.
export function hasRoom(projects: readonly Project[], saved: SavedRuns, key: string, total: number): boolean {
  const holders = slotHolders(projects, saved.runs, unknownKeys(saved));
  return holders.has(key) || holders.size < total;
}
