// The shape of GET /api/board (worker/README.md's Interface), as far as the app reads it.
export type CardDot = 'ask' | 'live' | 'stuck' | 'pr' | 'hollow' | 'done';
export type StoryBarState = 'done' | 'inProgress' | 'question' | 'stuck' | 'empty';
export type CardLane = 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';
export type NeedKind = 'question' | 'planGate' | 'stuck';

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
  } | null;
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

type Unknown = Readonly<Record<string, unknown>>;

const object = (value: unknown): Unknown => (value !== null && typeof value === 'object' ? value as Unknown : {});

const texts = (value: unknown, ...fields: readonly string[]): boolean =>
  fields.every((field) => typeof object(value)[field] === 'string');

const numbers = (value: unknown, ...fields: readonly string[]): boolean =>
  fields.every((field) => typeof object(value)[field] === 'number');

const listOf = (value: unknown, is: (each: unknown) => boolean): boolean => Array.isArray(value) && value.every(is);

const COLUMNS = ['needsYou', 'upNext', 'running', 'inPr', 'merged'] as const;

const isSummary = (value: unknown): boolean =>
  texts(value, 'dot') && numbers(value, 'open') && numbers(object(value)['counts'], ...COLUMNS);

// The fields that may be null must still be there: a card without them is not one this app can show.
const isWaitsOn = (value: unknown): boolean => value === null || texts(value, 'project', 'fid', 'title');

const isAnswer = (value: unknown): boolean =>
  texts(value, 'id', 'label') && typeof object(value)['recommended'] === 'boolean';

const isNeed = (value: unknown): boolean =>
  value === null || (texts(value, 'kind', 'text', 'body') && listOf(object(value)['answers'], isAnswer));

const isCard = (value: unknown): boolean => {
  const { stories, readOnly, readOnlyReason, waitsOn, need } = object(value);
  return texts(value, 'project', 'fid', 'title', 'dot', 'line', 'lane')
    && listOf(stories, (story) => texts(story, 'sid', 'bar'))
    && typeof readOnly === 'boolean' && (readOnlyReason === null || typeof readOnlyReason === 'string')
    && isWaitsOn(waitsOn) && isNeed(need);
};

// The answer as a board, or nothing when it is not one this app understands.
export function asBoard(data: unknown): Board | undefined {
  const { projects, all, slots, columns } = object(data);
  const listed = listOf(projects, (project) => texts(project, 'id') && isSummary(project));
  const cards = COLUMNS.every((name) => listOf(object(columns)[name], isCard));
  const counted = numbers(slots, 'inUse', 'total');
  return listed && cards && counted && isSummary(all) ? data as Board : undefined;
}
