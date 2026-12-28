// The agents of the detail: the orchestrator and each sub-agent, with a state and what it is doing. Who is at work
// comes from the run itself where the worker drives it; the saved steps say what each did.
import type { AtWork } from './at-work.js';
import type { RunState } from './run-state.js';
import type { RunEntry } from './runs-file.js';
import { isReviewer } from './step-summary.js';
import type { AgentSteps, StepSummary } from './step-summary.js';

export interface AgentRow {
  readonly agent: string;
  readonly name: string;
  readonly state: 'live' | 'ask' | 'done' | 'todo';
  readonly line: string;
}

export interface AgentSource {
  readonly steps: StepSummary;
  readonly run: RunState;
  // A story has left pending or been saved.
  readonly started: boolean;
  readonly phase: string;
  // The running story's saved step, '' with none.
  readonly step: string;
  readonly now: number;
  // The sub-agents at work in a run this worker drives; null when it drives none.
  readonly atWork: readonly AtWork[] | null;
  // The worker's saved run of the Feature, when it has had one.
  readonly saved: Pick<RunEntry, 'run' | 'state'> | undefined;
}

type Shown = Pick<AgentRow, 'state' | 'line'>;

const ORCHESTRATOR = 'orchestrator';
const ALWAYS = ['story-builder', 'suite-runner', 'story-reviewer'];

const STEP_LABELS: Readonly<Record<string, string>> = {
  interface: 'write the interface',
  tests: 'write the tests',
  red: 'show them red',
  code: 'write the code',
  green: 'show them green',
  review: 'two reviews',
  commit: 'commit',
};
const PHASE_LABELS: Readonly<Record<string, string>> = { reviewing: 'review panel', testing: 'prove it' };
// The steps the orchestrator does itself; the others it hands to a sub-agent.
const OWN_STEPS: ReadonlySet<string> = new Set(['commit']);

const shown = (state: AgentRow['state'], line: string): Shown => ({ state, line });
const FINISHED = shown('done', 'finished its work');

function ago(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
  return minutes === 0 ? `${seconds}s ago` : `${minutes}m ${seconds % 60}s ago`;
}

// What the person holds up, or what waits for them.
function held({ run }: AgentSource): Shown | null {
  if (run.halted === 'paused' || run.halted === 'parked') return shown('todo', run.halted);
  if (run.asks === null) return null;
  return shown('ask', run.asks === 'stuck' ? 'stuck' : 'waiting on you');
}

// A build that a terminal carries on after a run of the worker's: it saves no steps, so none says who is at work.
const inTerminal = ({ run, atWork, saved }: AgentSource): boolean => run.moving && atWork === null && saved?.state === 'ended';

// The agents at work. A run the worker drives says it itself. Else the latest saved step does, when it is of the run
// that is on; a step of an earlier run says nothing of now.
function atWorkNow({ atWork, saved, steps }: AgentSource): readonly string[] {
  if (atWork !== null) return [...new Set(atWork.map((a) => a.agent))];
  const on = saved === undefined || (saved.state === 'running' && saved.run === steps.run);
  return on && steps.last !== null && steps.last !== ORCHESTRATOR ? [steps.last] : [];
}

function orchestratorShown(source: AgentSource): Shown {
  const { steps, run, started, phase, step } = source;
  if ((run.merged || run.inPr) && !run.moving) return FINISHED;
  const waits = held(source);
  if (waits !== null) return waits;
  if (!run.moving) return shown('todo', run.halted ?? (started || steps.last !== null ? 'idle' : 'not started'));
  const working = atWorkNow(source);
  if (working.length > 0) return shown('live', `handed off to ${working.join(' and ')}`);
  const own = OWN_STEPS.has(step) ? STEP_LABELS[step] : PHASE_LABELS[phase];
  return shown('live', own === undefined ? 'working' : `working · ${own}`);
}

const labelOf = ({ step }: AgentSteps, phase: string): string => STEP_LABELS[step ?? ''] ?? PHASE_LABELS[phase] ?? 'last step';

// What a sub-agent at work does: the step the story is at in a run the worker drives, else that of its latest step.
function workingLine({ atWork, steps, step, phase }: AgentSource, agent: string): string {
  const own = steps.agents.get(agent);
  if (atWork === null && own !== undefined) return `working · ${labelOf(own, phase)}`;
  const label = STEP_LABELS[step] ?? PHASE_LABELS[phase];
  return label === undefined ? 'working' : `working · ${label}`;
}

function subShown(source: AgentSource, agent: string): Shown {
  const { steps, run, started, phase, now } = source;
  const post = (run.merged || run.inPr) && !run.moving;
  if (!post && atWorkNow(source).includes(agent)) {
    const waits = held(source);
    if (waits !== null) return waits;
    if (run.moving) return shown('live', workingLine(source, agent));
    // The watchdog calls the run stuck: an agent still in its first command has no saved step, but has been used.
    if (source.atWork !== null && run.halted === 'no new step') return shown('todo', run.halted);
  }
  const own = steps.agents.get(agent);
  // With no saved step, only a run the worker drives can say that an agent has not worked.
  if (steps.last === null && (source.atWork === null || !started)) return post ? FINISHED : shown('todo', started ? 'idle' : 'not started');
  if (own === undefined) return shown('todo', inTerminal(source) ? 'idle' : 'not used yet');
  if (post) return FINISHED;
  return shown('done', `${labelOf(own, phase)} · ${ago(now - Date.parse(own.ts))}`);
}

// How many reviewers of this type work together, or last did, in the run that is on or ran last.
function reviewersOf(source: AgentSource, agent: string): number {
  const { steps, atWork, saved } = source;
  const round = steps.rounds.get(agent);
  const current = inTerminal(source) ? null : (saved?.run ?? steps.run);
  const counted = round !== undefined && round.run === current ? round : undefined;
  const now = (atWork ?? []).filter((a) => a.agent === agent).map((a) => a.agentId);
  if (now.length === 0) return counted?.ids.length ?? 0;
  return new Set([...now, ...(counted?.open === true ? counted.ids : [])]).size;
}

function nameOf(source: AgentSource, agent: string): string {
  const together = isReviewer(agent) ? reviewersOf(source, agent) : 0;
  return together > 1 ? `${agent} × ${together}` : agent;
}

export function runAgents(source: AgentSource): readonly AgentRow[] {
  const saved = [...source.steps.agents].sort(([, a], [, b]) => a.first - b.first).map(([agent]) => agent);
  const others = [...new Set([...saved, ...(source.atWork ?? []).map((a) => a.agent)])]
    .filter((agent) => agent !== ORCHESTRATOR && !ALWAYS.includes(agent));
  return [
    { agent: ORCHESTRATOR, name: 'Orchestrator', ...orchestratorShown(source) },
    ...[...ALWAYS, ...others].map((agent) => ({ agent, name: nameOf(source, agent), ...subShown(source, agent) })),
  ];
}
