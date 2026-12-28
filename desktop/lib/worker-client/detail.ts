// The shape of GET /api/features/<project>/<fid> (worker/README.md's Interface), as far as the app reads it.
import type { ActivityEvent } from './activity.js';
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

export interface FeatureStory {
  readonly sid: string;
  readonly title: string;
  readonly status: string;
  // Empty when not known.
  readonly started: string;
}

export interface FeatureChanges {
  readonly files: readonly { readonly path: string; readonly added: number; readonly removed: number }[];
  readonly patch: string;
  // The patch, or the list of files, was cut.
  readonly truncated: boolean;
}

export interface Todo {
  readonly title: string;
  readonly items: readonly { readonly label: string; readonly state: 'done' | 'now' | 'todo' }[];
}

export interface FeatureDetail {
  readonly title: string;
  readonly branch: string;
  readonly started: string;
  readonly stories: readonly FeatureStory[];
  readonly plan: { readonly version: number; readonly text: string };
  // null when git cannot give them; `warnings` then says why.
  readonly changes: FeatureChanges | null;
  readonly readOnly: boolean;
  readonly warnings: readonly string[];
  // Left out by a worker of an earlier version.
  readonly todo?: Todo | null;
  readonly activity?: readonly ActivityEvent[];
  readonly card: BoardCard | null;
  readonly featureLine: readonly LineEntry[];
  readonly tests: { readonly passed: number; readonly total: number } | null;
  readonly agents: readonly AgentRow[];
  readonly contextUsed: { readonly percent: number } | null;
}

const isNullOr = (value: unknown, is: (there: unknown) => boolean): boolean => value === null || is(value);

const isText = (value: unknown): boolean => typeof value === 'string';

const isChanges = (changes: unknown): boolean => {
  const { files, truncated } = object(changes);
  return texts(changes, 'patch') && typeof truncated === 'boolean'
    && listOf(files, (file) => texts(file, 'path') && numbers(file, 'added', 'removed'));
};

const isTodo = (todo: unknown): boolean =>
  texts(todo, 'title') && listOf(object(todo)['items'], (item) => texts(item, 'label', 'state'));

// What the run screen's centre reads.
function isCentre(data: unknown): boolean {
  const { plan, changes, readOnly, warnings, todo, activity } = object(data);
  return texts(plan, 'text') && numbers(plan, 'version') && isNullOr(changes, isChanges)
    && typeof readOnly === 'boolean' && listOf(warnings, isText)
    && (todo === undefined || isNullOr(todo, isTodo))
    && (activity === undefined || listOf(activity, (event) => texts(event, 'ts', 'kind', 'text')));
}

// The answer as a Feature's detail, or nothing when it is not one this app understands. The card is read as the
// board's is, which the board checks.
export function asDetail(data: unknown): FeatureDetail | undefined {
  const { stories, featureLine, agents, tests, contextUsed } = object(data);
  const whole = texts(data, 'title', 'branch', 'started')
    && listOf(stories, (story) => texts(story, 'sid', 'title', 'status', 'started'))
    && listOf(featureLine, (entry) => texts(entry, 'key', 'label', 'sub', 'state'))
    && listOf(agents, (row) => texts(row, 'agent', 'name', 'state', 'line'))
    && isNullOr(tests, (count) => numbers(count, 'passed', 'total'))
    && isNullOr(contextUsed, (used) => numbers(used, 'percent'))
    && isCentre(data);
  return whole ? data as FeatureDetail : undefined;
}
