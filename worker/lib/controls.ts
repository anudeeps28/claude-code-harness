// Pause, Stop now, Park and Resume: what counts as pausing, paused or parked, which control a build's state allows, and
// the words a card uses for where it is.
import type { FeatureState } from './readers/feature-state.js';
import type { RunEntry } from './runs-file.js';

export type Action = 'pause' | 'stop' | 'park' | 'resume';

// What runs.json saves about a run a control has touched. `pausing` and `parking` while its processes are still there.
export const SAVED_CONTROLS = ['pausing', 'parking', 'paused', 'parked'] as const;
export type SavedControl = (typeof SAVED_CONTROLS)[number];

// What a build is, of those four, or null. `queuedParked`: Up next lists it as parked. `holdsSlot`: its ended run
// still holds one.
export function controlOf(run: Pick<RunEntry, 'state' | 'control'> | undefined, queuedParked: boolean, holdsSlot: boolean): SavedControl | null {
  if (run?.state === 'running') return run.control === 'pausing' || run.control === 'parking' ? run.control : null;
  if (queuedParked) return 'parked';
  return run?.control === 'paused' && holdsSlot ? 'paused' : null;
}

// `stopped`: the run ended by itself before its PR or its finish. `waiting`: a resumed parked build that waits in Up
// next. `none`: there is no build of the worker's to act on.
export type BuildState = 'running' | SavedControl | 'stopped' | 'waiting' | 'none';

// What an allowed control leads to. `waiting`: back in Up next.
type Next = SavedControl | 'running' | 'waiting';

export const MOVES: Readonly<Record<BuildState, Readonly<Partial<Record<Action, Next>>>>> = {
  running: { pause: 'pausing', stop: 'paused', park: 'parking' },
  pausing: { stop: 'paused', park: 'parking' },
  parking: { stop: 'paused' },
  paused: { park: 'parked', resume: 'running' },
  stopped: { park: 'parked', resume: 'running' },
  parked: { resume: 'waiting' },
  waiting: { park: 'parked' },
  none: {},
};

export const DESCRIBED: Readonly<Record<BuildState, string>> = {
  running: 'running',
  pausing: 'already pausing',
  parking: 'already being parked',
  paused: 'paused',
  stopped: 'stopped',
  parked: 'parked',
  waiting: 'waiting in Up next',
  none: 'not on: the worker has no unfinished build of it',
};

const STEP_WORDS: Readonly<Record<string, string>> = {
  interface: 'write the interface',
  tests: 'write the tests',
  red: 'see the tests fail',
  code: 'write the code',
  green: 'run the tests',
  review: 'review the story',
  commit: 'commit the story',
};

const PHASE_WORDS: Readonly<Record<string, string>> = {
  planning: 'planning',
  coding: 'the build',
  testing: 'the tests',
  reviewing: 'the review',
  proving: 'the proof',
  shipping: 'the PR',
};

const wordFor = (words: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.hasOwn(words, key) ? words[key] : undefined;

// The words for the story step in flight, which is the one a resume starts at; outside a story step, for the phase.
// Undefined when the files name neither.
export function stepWords({ header, stories }: FeatureState): string | undefined {
  const step = stories.find((s) => s.status === 'running')?.['step'];
  return wordFor(STEP_WORDS, step ?? '') ?? wordFor(PHASE_WORDS, header['phase'] ?? '');
}
