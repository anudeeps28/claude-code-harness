// The shape of GET /api/board (worker/README.md's Interface), as far as the app reads it.
import { listOf, numbers, object, texts } from './shape.js';

export type CardDot = 'ask' | 'live' | 'stuck' | 'pr' | 'hollow' | 'done';
export type StoryBarState = 'done' | 'inProgress' | 'question' | 'stuck' | 'empty';
export type CardLane = 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';
export type NeedKind = 'question' | 'planGate' | 'stuck' | 'finished';

// A Feature that started although the one it waits for is not finished.
export interface Started {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
  readonly canPause: boolean;
}

export interface BoardCard {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
  readonly dot: CardDot;
  readonly stories: readonly { readonly sid: string; readonly bar: StoryBarState }[];
  readonly readOnly: boolean;
  readonly readOnlyReason: string | null;
  // The text under the title, in the worker's words.
  readonly line: string;
  // The column the Feature belongs in, whether or not it needs you.
  readonly lane: CardLane;
  readonly waitsOn: { readonly project: string; readonly fid: string; readonly title: string } | null;
  readonly need: {
    readonly kind: NeedKind;
    readonly text: string;
    readonly body: string;
    readonly answers: readonly { readonly id: string; readonly label: string; readonly recommended: boolean }[];
    // What an answer to "Is it finished?" names; the first one.
    readonly ids?: readonly string[];
  } | null;
  readonly control?: 'pausing' | 'paused' | 'parked' | null;
  // A terminal build in Running with no new step for 30 minutes.
  readonly stale?: boolean;
  readonly started?: readonly Started[];
}

export interface Counts {
  readonly needsYou: number;
  readonly upNext: number;
  readonly running: number;
  readonly inPr: number;
  readonly merged: number;
}

export interface Summary {
  readonly dot: CardDot;
  readonly open: number;
  readonly counts: Counts;
}

export interface Board {
  readonly projects: readonly (Summary & { readonly id: string })[];
  readonly all: Summary;
  readonly slots: { readonly inUse: number; readonly total: number };
  readonly columns: Readonly<Record<keyof Counts, readonly BoardCard[]>>;
}

const COLUMNS = ['needsYou', 'upNext', 'running', 'inPr', 'merged'] as const;

const isSummary = (value: unknown): boolean =>
  texts(value, 'dot') && numbers(value, 'open') && numbers(object(value)['counts'], ...COLUMNS);

// The fields that may be null must still be there: a card without them is not one this app can show.
const isWaitsOn = (value: unknown): boolean => value === null || texts(value, 'project', 'fid', 'title');

const isAnswer = (value: unknown): boolean =>
  texts(value, 'id', 'label') && typeof object(value)['recommended'] === 'boolean';

const isId = (value: unknown): boolean => typeof value === 'string';

// A question whose answers are sent must say what they answer.
const isNeed = (value: unknown): boolean =>
  value === null || (texts(value, 'kind', 'text', 'body') && listOf(object(value)['answers'], isAnswer)
    && (object(value)['kind'] !== 'finished' || listOf(object(value)['ids'], isId)));

// A card with nothing started may come without the list; what is there must be whole.
const isStarted = (value: unknown): boolean => value === undefined
  || listOf(value, (each) => texts(each, 'project', 'fid', 'title') && typeof object(each)['canPause'] === 'boolean');

const CONTROLS: ReadonlySet<unknown> = new Set([undefined, null, 'pausing', 'paused', 'parked']);

const isCard = (value: unknown): boolean => {
  const { stories, readOnly, readOnlyReason, waitsOn, need, started, control, stale } = object(value);
  return texts(value, 'project', 'fid', 'title', 'dot', 'line', 'lane')
    && listOf(stories, (story) => texts(story, 'sid', 'bar'))
    && typeof readOnly === 'boolean' && (readOnlyReason === null || typeof readOnlyReason === 'string')
    && (stale === undefined || typeof stale === 'boolean') && CONTROLS.has(control)
    && isWaitsOn(waitsOn) && isNeed(need) && isStarted(started);
};

// The answer as a board, or nothing when it is not one this app understands.
export function asBoard(data: unknown): Board | undefined {
  const { projects, all, slots, columns } = object(data);
  const listed = listOf(projects, (project) => texts(project, 'id') && isSummary(project));
  const cards = COLUMNS.every((name) => listOf(object(columns)[name], isCard));
  const counted = numbers(slots, 'inUse', 'total');
  return listed && cards && counted && isSummary(all) ? data as Board : undefined;
}
