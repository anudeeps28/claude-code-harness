// The shape of GET /api/features/<project>/<fid> (worker/README.md's Interface), as far as the app reads it.
import type { BoardCard } from './board.js';
import { listOf, numbers, object, texts } from './shape.js';

export type LineState = 'done' | 'ask' | 'live' | 'stuck' | 'pr' | 'todo' | 'gate';
export type AgentState = 'live' | 'ask' | 'done' | 'todo';

export interface LineEntry {
  readonly key: string;
  readonly label: string;
  readonly sub: string;
  readonly state: LineState;
}

export interface AgentRow {
  readonly agent: string;
  readonly name: string;
  readonly state: AgentState;
  // What it is doing, in the worker's words.
  readonly line: string;
}

export interface FeatureDetail {
  readonly title: string;
  readonly branch: string;
  readonly started: string;
  readonly stories: readonly { readonly status: string }[];
  readonly card: BoardCard | null;
  readonly featureLine: readonly LineEntry[];
  readonly tests: { readonly passed: number; readonly total: number } | null;
  readonly agents: readonly AgentRow[];
  readonly contextUsed: { readonly percent: number } | null;
}

const isNullOr = (value: unknown, is: (there: unknown) => boolean): boolean => value === null || is(value);

// The answer as a Feature's detail, or nothing when it is not one this app understands. The card is read as the
// board's is, which the board checks.
export function asDetail(data: unknown): FeatureDetail | undefined {
  const { stories, featureLine, agents, tests, contextUsed } = object(data);
  const whole = texts(data, 'title', 'branch', 'started')
    && listOf(stories, (story) => texts(story, 'status'))
    && listOf(featureLine, (entry) => texts(entry, 'key', 'label', 'sub', 'state'))
    && listOf(agents, (row) => texts(row, 'agent', 'name', 'state', 'line'))
    && isNullOr(tests, (count) => numbers(count, 'passed', 'total'))
    && isNullOr(contextUsed, (used) => numbers(used, 'percent'));
  return whole ? data as FeatureDetail : undefined;
}
