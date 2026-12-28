// One run the worker has going: its events, its end, and the ending of it that Pause, Stop now and Park ask for.
import type { AgentRun, AgentStatus } from './agents/adapter.js';
import type { AgentEvent, RunEvent } from './agents/events.js';
import type { AtWork } from './at-work.js';
import { loadFeature } from './board-files.js';
import { controlOf } from './controls.js';
import { watchGate } from './gate.js';
import type { GateWatch } from './gate.js';
import { HttpError } from './http-json.js';
import { maskText } from './mask.js';
import type { Project } from './projects.js';
import type { Prepared } from './run-checks.js';
import { savedRun, settleEnded, settlePlan } from './run-end.js';
import { watchQuestions } from './run-questions.js';
import { createRunWatch } from './run-watch.js';
import { gateReached } from './slots.js';
import type { RunWatch } from './run-watch.js';
import { readSavedRuns, startRunIfUnchanged, updateRun, usableRuns } from './runs-file.js';
import type { RunEntry, SavedRuns } from './runs-file.js';
import type { Steps } from './steps.js';
import { watchStep } from './step-watch.js';
import type { WatchListener } from './watch.js';
import { limitMsOf } from './watchdog.js';
import type { LiveView } from './watchdog.js';

const RETRY_MS = 15_000;

export interface LiveOptions {
  readonly home: string;
  readonly publish: (event: RunEvent) => void;
  // Given every published event of one run, for its step history.
  readonly recorder: Steps['forRun'];
  // The card of this Feature may have changed.
  readonly changed: (project: string, fid: string) => void;
  // A run ended or gave up its slot; told after `changed`.
  readonly ended: () => void;
  // Tells of every change under a project's tasks/.
  readonly subscribe: (listener: WatchListener) => () => void;
  // How long until a run that could not be settled is tried again; only a test sets it.
  readonly retryMs?: number;
  // How long without a new step is stuck, instead of the setting; only a test sets it.
  readonly watchdogMs?: number;
  // How long a planning run is left after its gate was shown; only a test sets it.
  readonly gateMs?: number;
}

export interface Launch {
  readonly project: Project;
  readonly fid: string;
  readonly prepared: Prepared;
  // The Feature's saved entry as it was read, before this start.
  readonly seen: RunEntry | undefined;
  readonly ownerStart: string | undefined;
  // As `bootId` in lib/spawn.ts gives it.
  readonly boot: string | undefined;
  // The id of the Up next entry this start is from.
  readonly queued: string | undefined;
  // Whether the saved runs still leave a slot, asked as the run is saved.
  readonly room: (saved: SavedRuns) => boolean;
  // Set for a planning run, with the typed answers there are as it starts.
  readonly planning?: { readonly asked: Readonly<Record<string, string>> } | undefined;
  // Takes the run out of the worker's list.
  readonly forget: () => void;
}

export interface LiveRun {
  readonly agent: AgentRun;
  // Its turn is over and either a question of the Feature is open or nothing is left that is waited for: no step
  // comes until the person answers.
  waiting(): boolean;
  // What it shows beyond its Feature's files.
  view(): LiveView | null;
  context(): AgentStatus['context'];
  // The sub-agents at work in it now.
  atWork(): readonly AtWork[];
  // Its last open question has been answered: it is asked to end once its turn is over, to be carried on.
  answered(): void;
  wasAnswered(): boolean;
  // Ends the run at the next step-finished line.
  watch(): void;
  // Ends every process of the run now and saves what became of it.
  end(): Promise<void>;
  // As `end`, for a stop of the worker: what it ends is saved as a control before it is ended.
  halt(): Promise<void>;
  // The program has ended: by a control, or by itself.
  exited(): void;
}

export const endQuietly = (agent: AgentRun): Promise<unknown> =>
  agent.end().catch((error: unknown) => console.error(`runs: a run could not be ended: ${(error as Error).message}`));

// Names the run of each of its events, sends it on and records its steps.
function stamperOf(options: LiveOptions, project: Project, fid: string, { adapter, request }: Prepared): (event: AgentEvent) => void {
  const record = options.recorder(project, fid, adapter.effectOf);
  return (event) => {
    const stamped = { ...event, ts: new Date().toISOString(), project: project.id, fid, run: request.sessionId };
    options.publish(stamped);
    record(stamped);
  };
}

function entryOf({ project, fid, prepared, ownerStart, boot, queued, planning }: Launch, pid: number): RunEntry {
  return {
    project: project.id, fid, run: prepared.request.sessionId, pid, startedBy: Date.now(), owner: process.pid, state: 'running',
    ...(boot === undefined ? {} : { boot }),
    ...(planning === undefined ? {} : { kind: 'plan' as const, asked: planning.asked }),
    ...(ownerStart === undefined ? {} : { ownerStart }),
    ...(queued === undefined ? {} : { queued }),
    ...(prepared.claimBefore === undefined ? {} : { claimBefore: prepared.claimBefore }),
    ...(prepared.takeOver === true ? { ownClaim: true } : {}),
  };
}

// Whether a Pause or a Park of this run waits for its processes to be gone.
function pending(home: string, entry: RunEntry): boolean {
  return controlOf(savedRun(home, entry), false, false) !== null;
}

// An end that nobody asked for.
function endedByItself(options: LiveOptions, launch: Launch, entry: RunEntry, found: Partial<RunEntry>): void {
  try {
    updateRun(options.home, entry, { ...found, state: 'ended', left: undefined });
  } catch (error) {
    // The next start checks the saved entry against the process, so a stale 'running' ends nothing of another's.
    console.error(`runs: the end of the run of ${launch.fid} was not saved: ${(error as Error).message}`);
  }
  launch.forget();
  options.ended();
}

// What a try asks for: to be made again after a while, or to be forgotten so that a later call tries anew. With
// neither, it was the last one.
type Tried = 'again' | 'drop' | undefined;

// One try at a time, and one that fails is made again, until `halt`.
function oneAtATime(retryMs: number, attempt: () => Promise<Tried>, failedWith: (error: unknown) => void) {
  let current: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let failed = false;
  let halting = false;
  const after = (tried: Tried): void => {
    if (tried === undefined) return;
    current = null;
    if (tried === 'drop') return;
    failed = true;
    clearTimeout(timer);
    if (!halting) timer = setTimeout(() => void run(), retryMs).unref();
  };
  const run = (): Promise<void> => {
    clearTimeout(timer);
    current ??= attempt().then(after, (error: unknown) => {
      failedWith(error);
      after('again');
    });
    return current;
  };
  return {
    run,
    failed: () => failed,
    idle: () => current === null && !failed,
    // Waits for the try that is on; none is made by itself after it.
    halt: async (): Promise<void> => {
      halting = true;
      clearTimeout(timer);
      await current;
    },
  };
}

// Saves why processes of the run are still there, for its card; 'drop' when the run is not saved as running.
function saveLeft(options: LiveOptions, { project, fid }: Launch, entry: RunEntry, why: string): Tried {
  const now = savedRun(options.home, entry);
  if (now?.state !== 'running') return 'drop';
  if (now.left !== why) {
    console.warn(`runs: ${why}`);
    updateRun(options.home, entry, { left: why });
    options.changed(project.id, fid);
  }
  return 'again';
}

// Saves what became of a run that has no process left, and lets it go. `leftOn`: as `Ended` in lib/spawn.ts gives it.
async function saveEnded(
  options: LiveOptions, launch: Launch, entry: RunEntry, byItself: boolean, asks: boolean, leftOn: readonly string[],
): Promise<void> {
  // A control may have been pressed meanwhile.
  if (byItself && !pending(options.home, entry)) {
    const reached = await settlePlan(options.home, launch.project, entry);
    // Also one pressed while the approval was looked at.
    const found = { ...reached, ...(asks ? { asks } : {}), ...(leftOn.length > 0 ? { leftOn } : {}) };
    if (!pending(options.home, entry)) return endedByItself(options, launch, entry, found);
  }
  await settleEnded(options.home, launch.project, entry, leftOn);
  launch.forget();
  options.ended();
}

// The ending of a run, for a control or of a program that has ended by itself: saved only when nothing of the run is
// left, so that nothing of it is on when Park or Resume is pressed. It is tried until the run is settled or the worker
// stops. `asks`: whether the build has stopped at a stuck story or a
// question, also one that was answered while it was still ending.
function endingOf(options: LiveOptions, launch: Launch, agent: AgentRun, entry: RunEntry, asks: () => boolean) {
  // The program ended with no control pressed and no ending asked for.
  let byItself = false;
  const attempt = async (): Promise<Tried> => {
    const { why, leftOn } = await agent.end().catch((error: unknown) => ({ why: (error as Error).message, leftOn: [] }));
    // While runs.json cannot be used nothing can be saved, so this throws and the ending is tried again.
    usableRuns(options.home);
    if (why !== null) return saveLeft(options, launch, entry, why);
    await saveEnded(options, launch, entry, byItself, asks(), leftOn);
    return undefined;
  };
  const tries = oneAtATime(options.retryMs ?? RETRY_MS, attempt, (error) =>
    console.error(`runs: the run of ${launch.fid} could not be ended: ${(error as Error).message}`));
  return {
    end: tries.run,
    failed: tries.failed,
    endedByItself: () => byItself,
    // The program has ended.
    exited: (): void => {
      if (tries.idle()) byItself = !pending(options.home, entry);
    },
    // For a stop of the worker: what is still not settled is tried once more, and nothing is tried after it.
    halt: async (): Promise<void> => {
      await tries.halt();
      // While runs.json cannot be used, nothing can be saved, and the program is ended all the same.
      if (readSavedRuns(options.home).problem !== undefined || savedRun(options.home, entry)?.state === 'running') await tries.run();
    },
  };
}

// Starts the program and saves its run, in one hold of runs.json: a start that another worker was faster than starts no
// program. A run that cannot be saved could not be cleaned up after a crash, so its program is ended and refused.
function started(options: LiveOptions, launch: Launch, start: () => AgentRun, refuse: () => void): { agent: AgentRun; entry: RunEntry } {
  const of = { project: launch.project.id, fid: launch.fid };
  let agent: AgentRun | undefined;
  try {
    const entry = startRunIfUnchanged(options.home, of, launch.seen, launch.room, () => {
      agent = start();
      return entryOf(launch, agent.pid);
    });
    if (entry === null) {
      throw new HttpError(409, `a run is already on: another worker on this home has just started ${launch.fid} or taken the last slot, or its project has been removed`);
    }
    return { agent: agent as unknown as AgentRun, entry };
  } catch (error) {
    refuse();
    if (agent !== undefined) void endQuietly(agent);
    throw error;
  }
}

// The run as Pause, Stop now, Park and a stop of the worker see it.
function handleOf(options: LiveOptions, launch: Launch, agent: AgentRun, entry: RunEntry, turn: Listeners, follow: RunWatch): LiveRun {
  const { project, fid } = launch;
  let unwatch: (() => void) | undefined;
  // The program has ended: no step-finished line comes any more.
  let gone = false;
  const ending = endingOf(options, launch, agent, entry, turn.stopsAtNeed);
  const unwatched = (work: () => Promise<void>): Promise<void> => {
    unwatch?.();
    // Also a watch that was asked for while the run was ending.
    return work().finally(() => {
      unwatch?.();
      unwatch = undefined;
    });
  };
  const end = (): Promise<void> => unwatched(ending.end);
  // A watch that is on is kept: a new one would not see a step that was saved since it began. A run whose ending has
  // failed is already half ended, so it waits for no step.
  const watch = (): void => {
    if (gone || ending.failed()) return void end();
    unwatch ??= watchStep({ projectDir: project.path, projectId: project.id, fid, subscribe: options.subscribe, onStep: () => void end() });
  };
  const exited = (): void => {
    gone = true;
    ending.exited();
    void end();
  };
  const halt = (): Promise<void> => {
    // One that ended by itself is not paused by the stop.
    try {
      if (!ending.endedByItself() && !pending(options.home, entry)) updateRun(options.home, entry, { control: 'pausing' });
    } catch (error) {
      console.error(`runs: the pause of ${fid} was not saved: ${(error as Error).message}`);
    }
    return unwatched(ending.halt);
  };
  const { waiting, answered, wasAnswered } = turn;
  return { agent, waiting, answered: () => answered(agent), wasAnswered, view: follow.view, context: follow.context, atWork: follow.atWork, watch, end, halt, exited };
}

// What follows one run beside its events: its watchdog and the questions it records.
function watchRun(options: LiveOptions, { project, fid, prepared, planning }: Launch, stamp: (event: AgentEvent) => void, agent: () => AgentRun) {
  const follow = createRunWatch({
    project,
    fid,
    planning: planning !== undefined,
    limitMs: limitMsOf(prepared.settings, options.watchdogMs),
    subscribe: options.subscribe,
    changed: () => options.changed(project.id, fid),
    agent,
    effectOf: prepared.adapter.effectOf,
  });
  const questions = watchQuestions(project.path, fid, (text) => {
    stamp({ kind: 'question', text, agent: 'orchestrator' });
    follow.look();
  });
  const stop = (): void => {
    questions.stop();
    follow.stop();
  };
  // The program has ended: a question written just before is still reported.
  const ended = (): void => {
    questions.poll();
    stop();
  };
  return { follow, stop, ended };
}

type Started = { readonly entry: RunEntry; readonly handle: LiveRun; readonly gate?: GateWatch | undefined };
type Listeners = ReturnType<typeof listenersOf>;

// The run's last message and why it ended are the program's own words: masked before they are kept or sent.
function masked(event: AgentEvent): AgentEvent {
  if (event.kind === 'turn-ended') return { ...event, text: maskText(event.text) };
  return event.kind === 'ended' ? { ...event, reason: maskText(event.reason) } : event;
}

const openQuestions = ({ project, fid }: Launch): number =>
  loadFeature(project.path, project.id, fid).value?.openQuestions.length ?? 0;

// A planning run writes its questions before its gate, so only the gate says that it waits.
const asks = (launch: Launch): boolean =>
  (launch.planning === undefined ? openQuestions(launch) > 0 : gateReached(launch.project, launch.fid));

const isStuck = ({ project, fid }: Launch): boolean =>
  loadFeature(project.path, project.id, fid).value?.state.stories.some((story) => story.status === 'stuck') === true;

// What is done with each event and each status of one run. `run` is asked only once the program is on.
function listenersOf(options: LiveOptions, launch: Launch, stamp: (event: AgentEvent) => void, watch: ReturnType<typeof watchRun>, run: () => Started) {
  // Set for a start that is refused. A program of it that could not be saved is no run, so nothing of it is reported or saved.
  let refused = false;
  let turnOver = false;
  let answered = false;
  const waiting = (): boolean => watch.follow.settled() || (turnOver && asks(launch));
  const endIfPausing = (): void => {
    if (pending(options.home, run().entry) && waiting()) void run().handle.end();
  };
  const onEvent = (raw: AgentEvent): void => {
    if (refused) return;
    const event = masked(raw);
    if (event.kind === 'ended') {
      watch.ended();
      run().gate?.stop();
    }
    stamp(event);
    // At a turn's end this also asks the program to end, when its files say so.
    watch.follow.event(event);
    if (event.kind === 'turn-ended') {
      turnOver = true;
      run().gate?.look();
      finishIfAnswered(run().handle.agent);
      endIfPausing();
    } else if (event.kind === 'text' || event.kind === 'thinking' || event.kind === 'tool-call') turnOver = false;
    else if (event.kind === 'ended') run().handle.exited();
  };
  const onStatus = (status: AgentStatus): void => {
    if (refused) return;
    watch.follow.status(status);
    if (status.settled) endIfPausing();
  };
  const refuse = (): void => {
    refused = true;
    watch.stop();
  };
  // Never in the middle of a turn, and not while another question is open.
  const finishIfAnswered = (agent: AgentRun): void => {
    if (answered && turnOver && openQuestions(launch) === 0) agent.finish();
  };
  const onAnswered = (agent: AgentRun): void => {
    answered = true;
    finishIfAnswered(agent);
  };
  return {
    waiting, onEvent, onStatus, refuse, turnOver: () => turnOver, answered: onAnswered, wasAnswered: () => answered,
    stopsAtNeed: () => launch.planning === undefined && (answered || asks(launch) || isStuck(launch)),
  };
}

// Ends a planning run at its gate.
function gateWatchOf(options: LiveOptions, { project, fid }: Launch, turnOver: () => boolean, handle: LiveRun): GateWatch {
  return watchGate({ project, fid, waitMs: options.gateMs, subscribe: options.subscribe, turnOver, end: () => void handle.end() });
}

// Starts the program and saves the run. The caller sends it its message.
export function launchRun(options: LiveOptions, launch: Launch): LiveRun {
  const { project, fid, prepared } = launch;
  // Set below, before the program's first event can arrive.
  let run: Started;
  const stamp = stamperOf(options, project, fid, prepared);
  const watch = watchRun(options, launch, stamp, () => run.handle.agent);
  const turn = listenersOf(options, launch, stamp, watch, () => run);
  const { onEvent, onStatus, refuse } = turn;
  const { agent, entry } = started(options, launch, () => prepared.adapter.start(prepared.request, onEvent, onStatus), refuse);
  const handle = handleOf(options, launch, agent, entry, turn, watch.follow);
  run = { entry, handle, gate: launch.planning === undefined ? undefined : gateWatchOf(options, launch, turn.turnOver, handle) };
  return run.handle;
}
