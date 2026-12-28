// The runs the worker owns: it starts them, pauses and ends them, and after a crash ends what was left.
import type { AgentStatus } from './agents/adapter.js';
import type { Waits } from './agents/claude.js';
import type { AtWork } from './at-work.js';
import { claimedSince, readClaim } from './claim.js';
import type { Action } from './controls.js';
import { typedAnswers } from './gate.js';
import { HttpError } from './http-json.js';
import { endLeftover, ownStart, recheckLeftOn } from './leftovers.js';
import { endQuietly, launchRun } from './live-run.js';
import type { LiveOptions, LiveRun } from './live-run.js';
import type { Project } from './projects.js';
import { readProjects } from './projects.js';
import { readQueue } from './queue.js';
import { loadFeature } from './board-files.js';
import { clearHangs, hideGate, takeClaim } from './implement-scripts.js';
import { bootId } from './spawn.js';
import { prepareRun, recheck } from './run-checks.js';
import type { Prepared } from './run-checks.js';
import { buildState, controlRun } from './run-control.js';
import type { ControlContext } from './run-control.js';
import { entryOf, readRuns, readSavedRuns, refuseUnknownRun,runKey, underRunsLock, updateRun, usableRuns } from './runs-file.js';
import type { RunEntry, SavedRuns } from './runs-file.js';
import type { LiveView } from './watchdog.js';

export interface RunsOptions extends LiveOptions {
  // How long a run's input stays open after its last turn; only a test sets it.
  readonly waits?: Waits;
}

// What a start from Up next adds.
export interface StartFrom {
  // The id of the entry; a run saved from it is not started again.
  readonly queued?: string;
  // A planning run; absent for a build.
  readonly kind?: 'plan' | undefined;
  // Whether the saved runs still leave a slot, asked as the run is saved.
  readonly room: (saved: SavedRuns) => boolean;
  // The checks that cost little, so that a refusal by them starts no other program.
  readonly precheck?: () => Promise<void>;
  // Runs once everything else allows the start; the program starts right after it.
  readonly prepare: () => Promise<void>;
}

export interface Runs {
  // The new run's id; an HttpError when it cannot start.
  start(project: Project, fid: string, from?: StartFrom): Promise<string>;
  // Throws what a start from the API would refuse with now; starts nothing.
  check(project: Project, fid: string, kind?: 'plan'): Promise<void>;
  // No question of the Feature is open after an answer: a build or planning run that waited for it is carried on in the
  // slot it kept. `wasOpen`: this answer closed the last one. A failure is said on the card, not thrown.
  answered(project: Project, fid: string, wasOpen: boolean): Promise<void>;
  // Pause, Stop now, Park or Resume; an HttpError when it does not fit.
  control(project: Project, fid: string, action: Action): Promise<void>;
  // `<project>/<fid>` of every Feature of `projects` whose run the worker owns.
  ownedKeys(projects: readonly Project[]): ReadonlySet<string>;
  // What the worker's runs show beyond their files, by `<project>/<fid>`.
  views(): ReadonlyMap<string, LiveView>;
  // The latest token counts of the Feature's run, also of one that has ended since this worker started.
  contextUsed(project: string, fid: string): AgentStatus['context'];
  // The sub-agents at work in this worker's run of the Feature; null while it has no run of it on.
  atWork(project: string, fid: string): readonly AtWork[] | null;
  // Whether a run of the Feature is starting or saved as running, by this worker or another on the same home.
  active(project: string, fid: string): boolean;
  // Calls `remove` only while no run of the project is starting or running; an HttpError naming them otherwise.
  removeIfIdle(project: string, remove: () => void): void;
  // Ends the processes a crashed worker left behind. Starts nothing.
  cleanUp(): Promise<void>;
  // Ends every run; no run starts afterwards.
  stopAll(): Promise<void>;
}

// An ended run stays the worker's until another session claims the Feature.
function stillOwn(project: Project, entry: RunEntry): boolean {
  const claim = readClaim(project.path, entry.fid);
  return claim !== null && !claimedSince(claim, entry);
}

// The runs this worker has going, and whether it is stopping.
interface Registry {
  live: ReadonlyMap<string, LiveRun>;
  // The token counts of each run that has ended.
  counted: ReadonlyMap<string, AgentStatus['context']>;
  readonly starting: Set<string>;
  closing: boolean;
  cleaned: Promise<unknown>;
}

interface Begin {
  readonly project: Project;
  readonly fid: string;
  readonly from?: StartFrom;
  // The person pressed Resume.
  readonly resume?: boolean;
}

const readSaved = (home: string, project: Project, fid: string): RunEntry | undefined =>
  entryOf(readRuns(home), { project: project.id, fid });

// The Feature's saved entry, once no run of it is left: a leftover is ended first, or the start is refused.
async function savedEntry(home: string, project: Project, fid: string): Promise<RunEntry | undefined> {
  refuseUnknownRun(home, project.id, fid);
  const saved = readSaved(home, project, fid);
  if (saved?.state !== 'running') return saved;
  const why = await endLeftover(home, saved);
  const now = readSaved(home, project, fid);
  if (now?.state !== 'running') return now;
  throw new HttpError(409, `a run is already on: the run of ${fid} is still saved as running (${why ?? 'another worker has just started it'})`);
}

// A run that a control ended, and any run after a planning run, goes on in a new session that takes its claim.
const takesOver = (saved: RunEntry | undefined): boolean => saved?.control !== undefined || saved?.kind === 'plan';

// Everything up to the start of the program: nothing is started when it throws.
async function prepare(options: RunsOptions, { project, fid, from, resume }: Begin) {
  const saved = await savedEntry(options.home, project, fid);
  if (from?.queued !== undefined && saved?.queued === from.queued) throw new HttpError(409, `${fid} has already been started`);
  await from?.precheck?.();
  // A start from Up next is what its entry says; a carried-on run is what it was.
  const kind = from === undefined ? saved?.kind : from.kind;
  const held = saved?.control !== undefined;
  const prepared = await prepareRun(options.home, project, fid, saved, { waits: options.waits, kind, resumes: resume === true || takesOver(saved) });
  const [ownerStart, boot] = await Promise.all([ownStart(), bootId()]);
  await from?.prepare();
  // A deliberate pause is no hang.
  if (held) await clearHangs(project, fid);
  if (kind === 'plan') await hideGate(project, fid);
  return { saved, prepared, ownerStart, boot, kind };
}

// Takes the claim of the worker's ended run for the new one, before the new one is told to do anything.
async function handOver(options: RunsOptions, { project, fid }: Begin, prepared: Prepared, live: LiveRun): Promise<void> {
  try {
    await takeClaim(project, fid, prepared.request.sessionId, prepared.claimBefore);
  } catch (error) {
    const entry = readSaved(options.home, project, fid);
    if (entry !== undefined) updateRun(options.home, entry, { control: 'pausing' });
    await live.end();
    throw error;
  }
}

// Asked as the run is saved: a project that another worker on this home has removed meanwhile gets no run.
const roomFor = (home: string, project: Project, from: StartFrom | undefined) => (saved: SavedRuns): boolean =>
  readProjects(home).some((p) => p.id === project.id && p.path === project.path) && (from?.room(saved) ?? true);

async function begin(options: RunsOptions, registry: Registry, wanted: Begin): Promise<string> {
  const { project, fid, from } = wanted;
  await registry.cleaned;
  const { saved, prepared, ownerStart, boot, kind } = await prepare(options, wanted);
  // Nothing below waits until the program is on: what is checked here still holds when it starts.
  recheck(options.home, project, fid, prepared, kind);
  if (registry.closing) throw new HttpError(409, 'the worker is stopping');
  const key = runKey(project.id, fid);
  const planning = kind === 'plan' ? { asked: typedAnswers(project, fid) } : undefined;
  // A planning run of a Feature that has no state yet has nothing to resume.
  const begun = kind !== 'plan' || loadFeature(project.path, project.id, fid).value?.hasState === true;
  const forget = (): void => {
    const answered = registry.live.get(key)?.wasAnswered() === true;
    registry.counted = new Map([...registry.counted, [key, registry.live.get(key)?.context() ?? null]]);
    registry.live = new Map([...registry.live].filter(([other]) => other !== key));
    options.changed(project.id, fid);
    // Its question was answered while it was still ending.
    if (answered) void carryOnOrSay(contextOf(options, registry), project, fid);
  };
  const room = roomFor(options.home, project, from);
  const live = launchRun(options, { project, fid, prepared, seen: saved, ownerStart, boot, queued: from?.queued, room, planning, forget });
  registry.live = new Map([...registry.live, [key, live]]);
  options.changed(project.id, fid);
  if (prepared.takeOver === true) await handOver(options, wanted, prepared, live);
  live.agent.send(begun ? `/implement --resume ${fid}` : `/implement ${fid}`);
  return prepared.request.sessionId;
}

function refuseBusy(registry: Registry, key: string, fid: string): void {
  if (registry.closing) throw new HttpError(409, 'the worker is stopping');
  if (registry.live.has(key) || registry.starting.has(key)) throw new HttpError(409, `a run is already on: this worker is running ${fid}`);
}

async function start(options: RunsOptions, registry: Registry, wanted: Begin): Promise<string> {
  const key = runKey(wanted.project.id, wanted.fid);
  refuseBusy(registry, key, wanted.fid);
  registry.starting.add(key);
  try {
    return await begin(options, registry, wanted);
  } finally {
    registry.starting.delete(key);
  }
}

async function check(options: RunsOptions, registry: Registry, project: Project, fid: string, kind?: 'plan'): Promise<void> {
  refuseBusy(registry, runKey(project.id, fid), fid);
  await registry.cleaned;
  const saved = await savedEntry(options.home, project, fid);
  // Only Resume carries a paused build on, also one that has become paused only now, as its leftover was ended.
  if (saved !== undefined && buildState(options.home, project, fid, saved) === 'paused') {
    throw new HttpError(409, `${fid} is paused: press Resume to carry it on`);
  }
  await prepareRun(options.home, project, fid, saved, { waits: options.waits, kind, resumes: takesOver(saved) });
}

// Resume, for a run that ended by itself and has no open question left: never one that was paused, parked or stopped
// by the person.
async function carryOn(context: ControlContext, project: Project, fid: string): Promise<void> {
  const saved = await context.settled(project, fid);
  if (saved === undefined || buildState(context.options.home, project, fid, saved) !== 'stopped') return;
  if ((loadFeature(project.path, project.id, fid).value?.openQuestions.length ?? 0) > 0) return;
  await controlRun(context, project, fid, 'resume');
}

// The answer is saved whatever happens here, so what keeps the run from starting is said on its card.
async function carryOnOrSay(context: ControlContext, project: Project, fid: string): Promise<void> {
  try {
    await carryOn(context, project, fid);
  } catch (error) {
    console.warn(`runs: ${fid} could not be carried on after the answer: ${(error as Error).message}`);
    const saved = context.saved(project, fid);
    if (saved?.state !== 'ended') return;
    updateRun(context.options.home, saved, { why: error instanceof HttpError ? error.message : 'see the worker log' });
    context.options.changed(project.id, fid);
  }
}

function ownedKeys(home: string, registry: Registry, projects: readonly Project[]): ReadonlySet<string> {
  const owned = readRuns(home).filter((entry) => {
    const project = projects.find((p) => p.id === entry.project);
    return project !== undefined && (registry.live.has(runKey(entry.project, entry.fid)) || stillOwn(project, entry));
  });
  return new Set([...registry.live.keys(), ...owned.map((entry) => runKey(entry.project, entry.fid))]);
}

// The Features of the project whose run is starting or may be on, by this worker or another on the same home.
function activeIn(registry: Registry, saved: SavedRuns, project: string): readonly string[] {
  const own = [...registry.live.keys(), ...registry.starting].filter((key) => key.startsWith(`${project}/`)).map((key) => key.slice(project.length + 1));
  const listed = [...saved.runs.filter((r) => r.state === 'running'), ...saved.unknown.filter((u) => !u.ended)];
  return [...new Set([...own, ...listed.filter((r) => r.project === project).map((r) => r.fid)])];
}

// While runs.json cannot be used, a run may be on for all anyone knows.
function active(home: string, registry: Registry, project: string, fid: string): boolean {
  const saved = readSavedRuns(home);
  return saved.problem !== undefined || activeIn(registry, saved, project).includes(fid);
}

// Decided and removed in one hold of runs.json, so that no run can start in between.
function removeIfIdle(home: string, registry: Registry, project: string, remove: () => void): void {
  underRunsLock(home, () => {
    const fids = activeIn(registry, usableRuns(home), project);
    if (fids.length > 0) throw new HttpError(409, `a run of this project is on: stop ${fids.join(', ')} first`);
    remove();
  });
}

// A crash between writing a parked entry and saving its run as parked leaves the run holding a slot.
function finishParks(home: string): void {
  const parked = new Set(readQueue(home).items.filter((e) => e.parked === true).map((e) => runKey(e.project, e.fid)));
  for (const entry of readRuns(home)) {
    if (entry.state === 'ended' && entry.control !== 'parked' && parked.has(runKey(entry.project, entry.fid))) {
      updateRun(home, entry, { control: 'parked' });
    }
  }
}

function views(registry: Registry): ReadonlyMap<string, LiveView> {
  return new Map([...registry.live].flatMap(([key, run]) => {
    const view = run.view();
    return view === null ? [] : [[key, view] as const];
  }));
}

function contextUsed(registry: Registry, key: string): AgentStatus['context'] {
  const run = registry.live.get(key);
  return run === undefined ? (registry.counted.get(key) ?? null) : run.context();
}

function cleanUp(home: string, registry: Registry): Promise<void> {
  const leftovers = readRuns(home).filter((r) => r.state === 'running' && !registry.live.has(runKey(r.project, r.fid)));
  // A note that could not be checked stays, and holds up nothing.
  const checked = recheckLeftOn(home).catch((error: unknown) => console.warn(`runs: the programs left on could not be checked: ${(error as Error).message}`));
  registry.cleaned = Promise.all([checked, ...leftovers.map((entry) => endLeftover(home, entry))])
    .then(() => finishParks(home))
    .catch((error: unknown) => console.warn(`runs: a leftover run could not be ended: ${(error as Error).message}`));
  return registry.cleaned.then(() => undefined);
}

function contextOf(options: RunsOptions, registry: Registry): ControlContext {
  return {
    options,
    live: (key) => registry.live.get(key),
    starting: (key) => registry.starting.has(key),
    saved: (project, fid) => readSaved(options.home, project, fid),
    settled: async (project, fid) => {
      await registry.cleaned;
      return savedEntry(options.home, project, fid);
    },
    restart: (project, fid) => start(options, registry, { project, fid, resume: true }),
  };
}

export function createRuns(options: RunsOptions): Runs {
  const registry: Registry = { live: new Map(), counted: new Map(), starting: new Set(), closing: false, cleaned: Promise.resolve() };
  const context = contextOf(options, registry);
  return {
    start: (project, fid, from) => start(options, registry, { project, fid, ...(from === undefined ? {} : { from }) }),
    check: (project, fid, kind) => check(options, registry, project, fid, kind),
    answered: async (project, fid, wasOpen) => {
      const live = registry.live.get(runKey(project.id, fid));
      // A run that is on is ended only for the answer it waited for.
      if (live !== undefined) return wasOpen ? live.answered() : undefined;
      // A run that had ended is carried on when this answer closed what it asked, or when carrying it on was refused
      // before: an old answer that is changed does not restart one that failed by itself.
      if (registry.closing || (!wasOpen && context.saved(project, fid)?.why === undefined)) return;
      await carryOnOrSay(context, project, fid);
    },
    control: async (project, fid, action) => {
      if (registry.closing) throw new HttpError(409, 'the worker is stopping');
      // A control that cannot be saved is not carried out.
      usableRuns(options.home);
      await controlRun(context, project, fid, action);
    },
    ownedKeys: (projects) => ownedKeys(options.home, registry, projects),
    views: () => views(registry),
    contextUsed: (project, fid) => contextUsed(registry, runKey(project, fid)),
    atWork: (project, fid) => registry.live.get(runKey(project, fid))?.atWork() ?? null,
    active: (project, fid) => active(options.home, registry, project, fid),
    removeIfIdle: (project, remove) => removeIfIdle(options.home, registry, project, remove),
    cleanUp: () => cleanUp(options.home, registry),
    stopAll: async () => {
      registry.closing = true;
      await Promise.all([...registry.live.values()].map((run) => run.halt().catch(() => endQuietly(run.agent))));
    },
  };
}
