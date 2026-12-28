// The to-do list of the story being built (worker/README.md's Interface): the six steps of a story, and "Write the
// interface" before them when the story changes an Interface. It follows the step saved in feature-state.md.
import { changesInterface } from './readers/plan-stories.js';
import type { StoryState } from './readers/feature-state.js';

export interface TodoItem {
  readonly label: string;
  readonly state: 'done' | 'now' | 'todo';
}

export interface RunTodo {
  readonly title: string;
  readonly items: readonly TodoItem[];
}

const INTERFACE = { step: 'interface', label: 'Write the interface' };
const STEPS = [
  { step: 'tests', label: 'Write the tests' },
  { step: 'red', label: 'Show them red' },
  { step: 'code', label: 'Write the code' },
  { step: 'green', label: 'Show them green' },
  { step: 'review', label: 'Two reviews' },
  { step: 'commit', label: 'Commit' },
];
// The story that runs now is shown; a stuck one, kept at its old step, only while none runs.
const BEING_BUILT = ['running', 'stuck'];

const stateAt = (at: number, now: number): TodoItem['state'] => {
  if (at === now) return 'now';
  return at < now ? 'done' : 'todo';
};

export function runTodo(stories: readonly StoryState[], plan: string): RunTodo | null {
  const current = BEING_BUILT.map((status) => stories.findIndex((s) => s.status === status)).find((at) => at >= 0);
  const index = current ?? -1;
  const story = stories[index];
  if (story === undefined) return null;
  const step = story['step'] ?? '';
  const withInterface = step === INTERFACE.step || changesInterface(plan, story.sid);
  const lines = withInterface ? [INTERFACE, ...STEPS] : STEPS;
  const now = lines.findIndex((line) => line.step === step);
  if (now < 0) return null;
  return { title: `story ${index + 1}`, items: lines.map(({ label }, at) => ({ label, state: stateAt(at, now) })) };
}
