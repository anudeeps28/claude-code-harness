// The words under a card's title (DESIGN.md §4.1 and the prototype). The app shows them as they are.
import type { FeatureFacts } from './board-files.js';
import { askedAt, askedStory, counted, stuckCause, stuckStory } from './board-need.js';

const MINUTE = 60 * 1000;

export const READY = 'Ready · starts at the next free slot';
export const WRITING_PLAN = 'Writing its plan · plan gate next';
export const STARTING = 'Starting';

export const STEP_WORDS: Readonly<Record<string, string>> = {
  interface: 'writing the interface',
  tests: 'writing tests',
  red: 'showing red',
  code: 'writing code',
  green: 'showing green',
  review: 'two reviews',
  commit: 'committing',
};

// A length of time in one unit: minutes under an hour, then hours under a day, then days.
export function span(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

// Under a minute, and a time ahead of this clock, is "just now".
export function ago(ms: number): string {
  return ms < MINUTE ? 'just now' : `${span(ms)} ago`;
}

// "finished": it is merged, and only the person's Yes is missing.
export function startsAfter(title: string, merged = false): string {
  return `Starts after ${title} is ${merged ? 'finished' : 'merged'}`;
}

export function gateLine(facts: FeatureFacts): string {
  return `Plan ready · ${counted(facts.openQuestions.length, 'question')} open`;
}

export function stuckLine(facts: FeatureFacts): string {
  const story = stuckStory(facts);
  const cause = stuckCause(facts);
  const words = story === null ? 'Stuck' : `Stuck on story ${story}`;
  return cause === null ? words : `${words} · ${cause}`;
}

export function questionLine(facts: FeatureFacts, now: number): string {
  const story = askedStory(facts);
  const at = askedAt(facts);
  const words = story === null ? 'Question' : `Question on story ${story}`;
  return at === null ? words : `${words} · ${ago(now - at)}`;
}

// A PR however progress.log writes it: "PR 97" or "PR #97".
export function prLine(detail: string): string {
  const number = /^PR\s*#?(\d+)/.exec(detail)?.[1];
  return number === undefined ? 'PR open' : `PR #${number}`;
}

// The step of the running story, or what the Feature does between and after its stories.
export function runningLine(facts: FeatureFacts): string {
  const { stories, header } = facts.state;
  const at = stories.findIndex((s) => s.status === 'running');
  if (at >= 0) return `Story ${at + 1} · ${STEP_WORDS[stories[at]?.['step'] ?? ''] ?? 'building'}`;
  if (header['phase'] === 'reviewing') return `Review panel · ${counted(facts.checksDone, 'check')} done`;
  if (header['phase'] === 'testing') return 'Prove it';
  if (header['phase'] === 'shipping') return 'Opening the PR';
  return 'Between stories';
}
