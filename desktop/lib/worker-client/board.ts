// The shape of GET /api/board (worker/README.md's Interface), as far as the app reads it.
import { listOf, numbers, object, texts } from './shape.js';

export type CardDot = 'ask' | 'live' | 'stuck' | 'pr' | 'hollow' | 'done';
export type StoryBarState = 'done' | 'inProgress' | 'question' | 'stuck' | 'empty';
export type CardLane = 'upNext' | 'running' | 'inPr' | 'merged' | 'completed' | 'parked';
export type NeedKind = 'question' | 'planGate' | 'stuck' | 'finished' | 'waiting';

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
  // How it stands, in the worker's words.
  readonly status: string;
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
  // 'pausing', 'paused' or 'parked'; a newer worker may say another word, which shows as no control state.
  readonly control?: string | null;
  // The number in Up next, from 1; null for a card that has none.
  readonly position?: number | null;
  // A terminal build in Running with no new step for 30 minutes.
  readonly stale?: boolean;
  readonly started?: readonly Started[];
}

export interface Counts {
  readonly needsYou: number;
  readonly upNext: number;
  readonly running: number;
  readonly inPr: number;
  // Absent from an older worker, which has no parked list either: none.
  readonly parked?: number;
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
  readonly columns: Readonly<Record<(typeof COLUMNS)[number], readonly BoardCard[]>>
    & { readonly parked?: readonly BoardCard[] };
}

// The counts the app shows; it shows none of the merged ones, so none is asked for.
const COUNTED = ['needsYou', 'upNext', 'running', 'inPr'] as const;
const COLUMNS = [...COUNTED, 'merged'] as const;

const isAbsentOr = (value: unknown, is: (there: unknown) => boolean): boolean => value === undefined || is(value);

const isSummary = (value: unknown): boolean =>
  texts(value, 'dot') && numbers(value, 'open') && numbers(object(value)['counts'], ...COUNTED)
  && isAbsentOr(object(object(value)['counts'])['parked'], (parked) => typeof parked === 'number');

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

const isControl = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';

const isCard = (value: unknown): boolean => {
  const { stories, readOnly, readOnlyReason, waitsOn, need, started, control, stale, position } = object(value);
  return texts(value, 'project', 'fid', 'title', 'dot', 'status', 'line', 'lane')
    && listOf(stories, (story) => texts(story, 'sid', 'bar'))
    && typeof readOnly === 'boolean' && (readOnlyReason === null || typeof readOnlyReason === 'string')
    && (stale === undefined || typeof stale === 'boolean') && isControl(control)
    && isAbsentOr(position, (number) => number === null || typeof number === 'number')
    && isWaitsOn(waitsOn) && isNeed(need) && isStarted(started);
};

// The answer as a board, or nothing when it is not one this app understands.
export function asBoard(data: unknown): Board | undefined {
  const { projects, all, slots, columns } = object(data);
  const listed = listOf(projects, (project) => texts(project, 'id') && isSummary(project));
  const cards = COLUMNS.every((name) => listOf(object(columns)[name], isCard))
    && isAbsentOr(object(columns)['parked'], (parked) => listOf(parked, isCard));
  const counted = numbers(slots, 'inUse', 'total');
  return listed && cards && counted && isSummary(all) ? data as Board : undefined;
}
