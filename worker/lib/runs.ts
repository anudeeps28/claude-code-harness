// The runs the worker owns: it starts them, reports their events, ends them, and after a crash ends what was left.
import type { AgentRun } from './agents/adapter.js';
import type { AgentEvent, RunEvent } from './agents/events.js';
import { readClaim } from './claim.js';
import { HttpError } from './http-json.js';
import { endLeftover, ownStart } from './leftovers.js';
import type { Project } from './projects.js';
import { prepareRun } from './run-checks.js';
import type { Prepared } from './run-checks.js';
import { watchQuestions } from './run-questions.js';
import { markEnded, readRuns, runKey, saveRunIfUnchanged } from './runs-file.js';
import type { RunEntry } from './runs-file.js';
import type { Steps } from './steps.js';

export interface RunsOptions {
  readonly home: string;
  readonly publish: (event: RunEvent) => void;
  // Given every published event of one run, for its step history.
  readonly recorder: Steps['forRun'];
  // A run of this Feature started or ended.
  readonly changed: (project: string, fid: string) => void;
}

export interface Runs {
  // The new run's id; an HttpError when it cannot start.
  start(project: Project, fid: string): Promise<string>;
  // `<project>/<fid>` of every Feature of `projects` whose run the worker owns.
  ownedKeys(projects: readonly Project[]): ReadonlySet<string>;
  // Whether a run of the Feature is starting or saved as running, by this worker or another on the same home.
  active(project: string, fid: string): boolean;
  // Ends the processes a crashed worker left behind. Starts nothing.
  cleanUp(): Promise<void>;
  // Ends every run; no run starts afterwards.
  stopAll(): Promise<void>;
}

// An ended run stays the worker's until another session claims the Feature.
function stillOwn(project: Project, entry: RunEntry): boolean {
  const claim = readClaim(project.path, entry.fid);
  return claim !== null && (claim.holder === null || claim.holder === entry.run);
}

const endQuietly = (agent: AgentRun): Promise<void> =>
  agent.end().catch((error: unknown) => console.error(`runs: a run could not be ended: ${(error as Error).message}`));

interface Launch {
  readonly project: Project;
  readonly fid: string;
  readonly prepared: Prepared;
  // The Feature's saved entry as it was read, before this start.
  readonly seen: RunEntry | undefined;
  readonly ownerStart: string | undefined;
  readonly onEnded: () => void;
}

// Names the run of each of its events, sends it on and records its steps.
function stamperOf(options: RunsOptions, project: Project, fid: string, { adapter, request }: Prepared): (event: AgentEvent) => void {
  const record = options.recorder(project, fid, adapter.effectOf);
  return (event) => {
    const stamped = { ...event, ts: new Date().toISOString(), project: project.id, fid, run: request.sessionId };
    options.publish(stamped);
    record(stamped);
  };
}

// Starts the program, saves the run and sends it its one message.
function launch(options: RunsOptions, { project, fid, prepared, seen, ownerStart, onEnded }: Launch): AgentRun {
  const { adapter, request } = prepared;
  // Set for a program another worker was faster than: it is no run, so nothing of it is reported or saved.
  let refused = false;
  const stamp = stamperOf(options, project, fid, prepared);
  const questions = watchQuestions(project.path, fid, (text) => stamp({ kind: 'question', text, agent: 'orchestrator' }));
  const entry = (pid: number, state: RunEntry['state']): RunEntry =>
    ({ project: project.id, fid, run: request.sessionId, pid, owner: process.pid, ...(ownerStart === undefined ? {} : { ownerStart }), state });
  const onEvent = (event: AgentEvent): void => {
    if (refused) return;
    if (event.kind === 'ended') {
      questions.poll();
      questions.stop();
    }
    stamp(event);
    // One message per run: the adapter ends the program once no background work is left.
    if (event.kind === 'turn-ended') agent.finish();
    if (event.kind !== 'ended') return;
    try {
      markEnded(options.home, entry(agent.pid, 'ended'));
    } catch (error) {
      // The next start checks the saved entry against the process, so a stale 'running' ends nothing of another's.
      console.error(`runs: the end of the run of ${fid} was not saved: ${(error as Error).message}`);
    }
    onEnded();
  };
  let agent: AgentRun;
  try {
    agent = adapter.start(request, onEvent);
  } catch (error) {
    questions.stop();
    throw error;
  }
  try {
    if (!saveRunIfUnchanged(options.home, entry(agent.pid, 'running'), seen)) {
      throw new HttpError(409, `a run is already on: another worker on this home has just started ${fid}`);
    }
  } catch (error) {
    // A run that is not saved could not be cleaned up after a crash.
    refused = true;
    questions.stop();
    endQuietly(agent);
    throw error;
  }
  agent.send(`/implement --resume ${fid}`);
  return agent;
}

// The runs this worker has going, and whether it is stopping.
interface Registry {
  live: ReadonlyMap<string, AgentRun>;
  readonly starting: Set<string>;
  closing: boolean;
  cleaned: Promise<unknown>;
}

// The Feature's saved entry, once no run of it is left: a leftover is ended first, or the start is refused.
async function savedEntry(home: string, project: Project, fid: string): Promise<RunEntry | undefined> {
  const read = (): RunEntry | undefined => readRuns(home).find((r) => r.project === project.id && r.fid === fid);
  const saved = read();
  if (saved?.state !== 'running') return saved;
  const why = await endLeftover(home, saved);
  const now = read();
  if (now?.state !== 'running') return now;
  throw new HttpError(409, `a run is already on: the run of ${fid} is still saved as running (${why ?? 'another worker has just started it'})`);
}

async function begin(options: RunsOptions, registry: Registry, project: Project, fid: string): Promise<string> {
  await registry.cleaned;
  const saved = await savedEntry(options.home, project, fid);
  const prepared = await prepareRun(options.home, project, fid, saved);
  const ownerStart = await ownStart();
  if (registry.closing) throw new HttpError(409, 'the worker is stopping');
  const key = runKey(project.id, fid);
  const forget = (): void => {
    registry.live = new Map([...registry.live].filter(([other]) => other !== key));
    options.changed(project.id, fid);
  };
  const agent = launch(options, { project, fid, prepared, seen: saved, ownerStart, onEnded: forget });
  registry.live = new Map([...registry.live, [key, agent]]);
  options.changed(project.id, fid);
  return prepared.request.sessionId;
}

async function start(options: RunsOptions, registry: Registry, project: Project, fid: string): Promise<string> {
  const key = runKey(project.id, fid);
  if (registry.closing) throw new HttpError(409, 'the worker is stopping');
  if (registry.live.has(key) || registry.starting.has(key)) throw new HttpError(409, `a run is already on: this worker is running ${fid}`);
  registry.starting.add(key);
  try {
    return await begin(options, registry, project, fid);
  } finally {
    registry.starting.delete(key);
  }
}

function ownedKeys(home: string, registry: Registry, projects: readonly Project[]): ReadonlySet<string> {
  const owned = readRuns(home).filter((entry) => {
    const project = projects.find((p) => p.id === entry.project);
    return project !== undefined && (registry.live.has(runKey(entry.project, entry.fid)) || stillOwn(project, entry));
  });
  return new Set([...registry.live.keys(), ...owned.map((entry) => runKey(entry.project, entry.fid))]);
}

function active(home: string, registry: Registry, project: string, fid: string): boolean {
  const key = runKey(project, fid);
  if (registry.live.has(key) || registry.starting.has(key)) return true;
  return readRuns(home).some((r) => r.state === 'running' && runKey(r.project, r.fid) === key);
}

function cleanUp(home: string, registry: Registry): Promise<void> {
  const leftovers = readRuns(home).filter((r) => r.state === 'running' && !registry.live.has(runKey(r.project, r.fid)));
  registry.cleaned = Promise.all(leftovers.map((entry) => endLeftover(home, entry))).catch((error: unknown) =>
    console.warn(`runs: a leftover run could not be ended: ${(error as Error).message}`),
  );
  return registry.cleaned.then(() => undefined);
}

export function createRuns(options: RunsOptions): Runs {
  const registry: Registry = { live: new Map(), starting: new Set(), closing: false, cleaned: Promise.resolve() };
  return {
    start: (project, fid) => start(options, registry, project, fid),
    ownedKeys: (projects) => ownedKeys(options.home, registry, projects),
    active: (project, fid) => active(options.home, registry, project, fid),
    cleanUp: () => cleanUp(options.home, registry),
    stopAll: async () => {
      registry.closing = true;
      await Promise.all([...registry.live.values()].map(endQuietly));
    },
  };
}
