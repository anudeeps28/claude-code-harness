// Carries out one of Pause, Stop now, Park and Resume on a Feature, when its state allows it (lib/controls.ts).
import { loadFeature } from './board-files.js';
import { hasRun } from './board-classify.js';
import { claimedSince, readClaim } from './claim.js';
import { controlOf, DESCRIBED, MOVES, stepWords } from './controls.js';
import type { Action, BuildState } from './controls.js';
import { HttpError } from './http-json.js';
import type { LiveOptions, LiveRun } from './live-run.js';
import type { Project } from './projects.js';
import { parkInQueue, readQueue, unparkInQueue } from './queue.js';
import { isLive } from './implement-scripts.js';
import { runKey, updateRun } from './runs-file.js';
import type { RunEntry } from './runs-file.js';
import { featureOver, slotHolders } from './slots.js';

export interface ControlContext {
  readonly options: LiveOptions;
  live(key: string): LiveRun | undefined;
  starting(key: string): boolean;
  // The Feature's saved entry as it stands.
  saved(project: Project, fid: string): RunEntry | undefined;
  // The same, once a run that a crashed worker left is ended; refused while another worker has it.
  settled(project: Project, fid: string): Promise<RunEntry | undefined>;
  // Starts a paused or stopped build again, in the slot it kept.
  restart(project: Project, fid: string): Promise<unknown>;
}

interface Target {
  readonly context: ControlContext;
  readonly project: Project;
  readonly fid: string;
  readonly saved: RunEntry | undefined;
}

export function buildState(home: string, project: Project, fid: string, saved: RunEntry | undefined): BuildState {
  const queued = readQueue(home).items.find((e) => e.project === project.id && e.fid === fid);
  const holds = saved !== undefined && slotHolders([project], [saved]).has(runKey(project.id, fid));
  const control = controlOf(saved, queued?.parked === true, holds);
  if (control !== null) return control;
  if (saved?.state === 'running') return 'running';
  if (queued?.resume === true) return 'waiting';
  return holds ? 'stopped' : 'none';
}

// Whether stories of the Feature have run.
export function workedOn(project: Project, fid: string): boolean {
  const facts = loadFeature(project.path, project.id, fid).value;
  return facts !== null && hasRun(facts);
}

// The worker's own Feature, or one that nothing else has touched: neither a claim nor a story that has run.
export function ownOrUntouched(project: Project, fid: string, saved: RunEntry | undefined): boolean {
  if (saved?.state === 'running') return true;
  const claim = readClaim(project.path, fid);
  if (saved !== undefined && (claim === null || !claimedSince(claim, saved))) return true;
  return (claim?.holder ?? null) === null && !workedOn(project, fid);
}

export const inTerminal = (fid: string): HttpError =>
  new HttpError(409, `${fid} is being built in a terminal: another session holds it, so the worker leaves it alone`);

// A build the worker did not start, or that another session has claimed since, is never touched. A parked one holds
// nothing, so a session that has gone quiet since does not keep it from the person who parked it.
async function refuseForeign({ project, fid, saved }: Target, state: BuildState): Promise<void> {
  if (ownOrUntouched(project, fid, saved)) return;
  if (saved !== undefined && (state === 'parked' || state === 'waiting') && !(await isLive(project, fid))) return;
  throw inTerminal(fid);
}

// Pause, Stop now and Park of a run that is on. The control is saved before anything is done about it.
async function hold({ context, project, fid, saved }: Target, action: Action): Promise<void> {
  const live = context.live(runKey(project.id, fid));
  if (live === undefined || saved === undefined) throw new HttpError(409, `this worker is not running ${fid}`);
  const { home, changed } = context.options;
  const facts = loadFeature(project.path, project.id, fid).value;
  const finishing = facts === null ? undefined : stepWords(facts.state);
  updateRun(home, saved, { control: action === 'park' ? 'parking' : 'pausing', finishing, left: undefined });
  changed(project.id, fid);
  if (action === 'stop' || live.waiting()) return live.end();
  live.watch();
}

// Park of a build whose run has ended: at once. The parked entry is written first, so a crash loses neither.
function park({ context, project, fid, saved }: Target): void {
  const { home, changed, ended } = context.options;
  parkInQueue(home, { project: project.id, fid, kind: saved?.kind });
  if (saved !== undefined) updateRun(home, saved, { control: 'parked' });
  changed(project.id, fid);
  ended();
}

function unpark({ context, project, fid, saved }: Target): void {
  const { home, changed } = context.options;
  // First: a run that is not saved as parked would take a slot again.
  if (saved !== undefined) updateRun(home, saved, { control: 'parked' });
  unparkInQueue(home, { project: project.id, fid, kind: saved?.kind }, featureOver(project, fid, saved?.startedBy));
  changed(project.id, fid);
}

export async function controlRun(context: ControlContext, project: Project, fid: string, action: Action): Promise<void> {
  const key = runKey(project.id, fid);
  if (context.starting(key)) throw new HttpError(409, `the build of ${fid} is just starting: try again`);
  const saved = context.live(key) === undefined ? await context.settled(project, fid) : context.saved(project, fid);
  const target = { context, project, fid, saved };
  const state = buildState(context.options.home, project, fid, saved);
  await refuseForeign(target, state);
  const next = MOVES[state][action];
  if (next === undefined) throw new HttpError(409, `${action} does not fit: the build of ${fid} is ${DESCRIBED[state]}`);
  if (next === 'waiting') return unpark(target);
  if (next === 'parked') return park(target);
  if (next === 'running') {
    await context.restart(project, fid);
    return;
  }
  await hold(target, action);
}
