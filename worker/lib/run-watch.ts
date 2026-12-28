// Follows one run of the worker: what it shows beyond its files (lib/watchdog.ts), and, after a turn that left it
// waiting, the files that say it has asked or finished after all.
import type { AgentAdapter, AgentRun, AgentStatus } from './agents/adapter.js';
import type { AgentEvent } from './agents/events.js';
import { createAtWork } from './at-work.js';
import type { AtWork } from './at-work.js';
import type { Project } from './projects.js';
import { featureOver } from './slots.js';
import { saidByFiles } from './waiting.js';
import { filesChangedAt, slept, viewOf } from './watchdog.js';
import type { Activity, LiveView } from './watchdog.js';
import { touchesFeature } from './watch.js';
import type { WatchListener } from './watch.js';

const BUSY = JSON.stringify({ kind: 'busy' } satisfies LiveView);
// Looks this often, for what comes with time or with a change that is not reported.
const LOOK_MS = 2000;

const NO_STATUS: AgentStatus = {
  turnOver: false, tellsIdle: false, settled: false, commandRunning: false, retryUntil: null, limit: null, context: null,
};

export interface RunWatchOptions {
  readonly project: Project;
  readonly fid: string;
  // A planning run.
  readonly planning?: boolean;
  // How long without a new step is stuck.
  readonly limitMs: number;
  readonly subscribe: (listener: WatchListener) => () => void;
  // The card of this Feature may have changed.
  readonly changed: () => void;
  readonly agent: () => AgentRun;
  readonly effectOf: AgentAdapter['effectOf'];
}

export interface RunWatch {
  event(event: AgentEvent): void;
  status(status: AgentStatus): void;
  // Looks at the files again.
  look(): void;
  settled(): boolean;
  view(): LiveView | null;
  context(): AgentStatus['context'];
  // The sub-agents at work now.
  atWork(): readonly AtWork[];
  stop(): void;
}

function after(activity: Activity, event: AgentEvent, effectOf: AgentAdapter['effectOf']): Activity {
  if (event.kind === 'usage' || event.kind === 'ended') return activity;
  const step = { ...activity, lastStepAt: Date.now() };
  const without = (drop: (id: string, agentId: string) => boolean) =>
    new Map([...step.running].filter(([id, agentId]) => !drop(id, agentId)));
  // A background helper's command goes on after the orchestrator's turn.
  if (event.kind === 'turn-ended') return { ...step, running: without((_, agentId) => agentId === ''), lastMessage: event.text };
  if (event.kind === 'tool-result') return { ...step, running: without((id) => id === event.callId) };
  if (event.kind !== 'tool-call' || effectOf(event.tool, event.input).kind !== 'shell') return step;
  return { ...step, running: new Map([...step.running, [event.callId, event.agentId ?? '']]) };
}

// Without the commands of the sub-agents that are gone.
function answerable(activity: Activity, agent: () => AgentRun): Activity {
  const running = [...activity.running].filter(([, agentId]) => agentId === '' || agent().helperGone?.(agentId) !== true);
  return running.length === activity.running.size ? activity : { ...activity, running: new Map(running) };
}

// A turn that begins is a step, however long the run has waited: the state may say so before any line of it does.
const beginsTurn = (before: AgentStatus, now: AgentStatus): boolean =>
  (before.settled && !now.settled) || (before.turnOver && !now.turnOver);

// Asks a run to end once its files say it has asked or finished: at its turn's end, or later. A program that does not
// say when it is idle cannot be told apart from a waiting one, so it is asked at every turn's end.
function createFinisher({ project, fid, agent, planning }: RunWatchOptions) {
  // What was asked for in this turn: nothing, an end, or an end with nothing left to build.
  let asked: 'no' | 'end' | 'over' = 'no';
  const began = Date.now();
  return {
    newTurn: (): void => void (asked = 'no'),
    decide: ({ tellsIdle }: AgentStatus, atTurnEnd: boolean): void => {
      if (asked === 'over' || (tellsIdle && !saidByFiles(project, fid, planning, began))) return;
      const over = featureOver(project, fid, began);
      // Asked again only when there is more to say: each time begins the wait for a shell anew.
      if (asked === 'end' && !over && !atTurnEnd) return;
      asked = over ? 'over' : 'end';
      agent().finish(over);
    },
  };
}

// What the run has been seen to do, and the clock of its silence, which leaves out the time the machine slept.
function createSilenceClock({ project, fid, limitMs, agent }: RunWatchOptions) {
  let activity: Activity = { lastStepAt: Date.now(), running: new Map(), lastMessage: '' };
  let lookedAt = Date.now();
  // Before anything reads or moves the last step.
  const awake = (): void => {
    const now = Date.now();
    activity = slept(activity, lookedAt, now);
    lookedAt = now;
  };
  return {
    move: (change: (seen: Activity) => Activity): void => {
      awake();
      activity = change(activity);
    },
    view: (status: AgentStatus): LiveView => {
      awake();
      activity = answerable(activity, agent);
      return viewOf({ status, activity, filesAt: filesChangedAt(project, fid), limitMs, now: Date.now() });
    },
  };
}

export function createRunWatch(options: RunWatchOptions): RunWatch {
  const { project, fid } = options;
  let status = NO_STATUS;
  let shown = BUSY;
  let stopped = false;
  const finisher = createFinisher(options);
  const clock = createSilenceClock(options);
  const helpers = createAtWork((agentId) => options.agent().helperGone?.(agentId));
  const view = (): LiveView | null => (stopped ? null : clock.view(status));
  const tell = (): void => {
    const now = JSON.stringify(view());
    if (now === shown) return;
    shown = now;
    options.changed();
  };
  const look = (): void => {
    if (stopped) return;
    // Without the idle state the end is asked for at the turn's end only.
    if (status.turnOver && status.tellsIdle) finisher.decide(status, false);
    tell();
  };
  const unsubscribe = options.subscribe(({ project: id, relPath }) => {
    if (id === project.id && touchesFeature(relPath, fid)) look();
  });
  const timer = setInterval(look, LOOK_MS).unref();
  return {
    event: (event) => {
      helpers.event(event);
      clock.move((seen) => after(seen, event, options.effectOf));
      if (event.kind === 'turn-ended') finisher.decide(status, true);
      // Only a card that says something of the run is changed by a step.
      if (event.kind === 'turn-ended' || shown !== BUSY) tell();
    },
    status: (next) => {
      if (status.turnOver && !next.turnOver) finisher.newTurn();
      clock.move((seen) => (beginsTurn(status, next) ? { ...seen, lastStepAt: Date.now() } : seen));
      status = next;
      look();
    },
    look,
    settled: () => status.settled,
    view,
    context: () => status.context,
    atWork: helpers.list,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
    },
  };
}
