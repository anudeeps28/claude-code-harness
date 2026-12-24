// The /api/board shape of worker/README.md's Interface.
import type { Project } from './projects.js';

export type Dot = 'ask' | 'live' | 'stuck' | 'pr' | 'hollow' | 'done';
export type Bar = 'done' | 'inProgress' | 'question' | 'stuck' | 'empty';

export interface BoardStory {
  readonly sid: string;
  readonly title: string;
  readonly bar: Bar;
}

export interface BoardCard {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
  readonly status: string;
  readonly dot: Dot;
  readonly stories: readonly BoardStory[];
  readonly readOnly: boolean;
  // null when the card is not read-only.
  readonly readOnlyReason: string | null;
  readonly stale: boolean;
  // The text under the title.
  readonly line: string;
  // The column the Feature belongs in, whether or not it needs you.
  readonly lane: Lane;
  // The unmerged Feature it waits on.
  readonly waitsOn: WaitsOn | null;
  readonly need: Need | null;
  readonly [NEEDS_READ]?: boolean;
}

export type Lane = 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';

export interface WaitsOn {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
}

// What the event stream needs to know and the board's JSON does not carry. Symbol keys: a copy made by spreading
// keeps them, and JSON leaves them out.
export const NEED_ITEMS = Symbol('needItems');
// True on a card built from a Feature whose files of needs were all read.
export const NEEDS_READ = Symbol('needsRead');

export interface NeedItem {
  readonly id: string;
  readonly kind: Need['kind'];
  // The sentence that announces it: plain text, one line.
  readonly text: string;
}

export interface Need {
  readonly [NEED_ITEMS]?: readonly NeedItem[];
  readonly kind: 'question' | 'planGate' | 'stuck';
  readonly text: string;
  readonly body: string;
  readonly answers: readonly { readonly id: string; readonly label: string; readonly recommended: boolean }[];
  // One lasting id for each open question, plan gate or stuck story of the Feature.
  readonly ids: readonly string[];
}

// What a project's cards, or all cards, come to. The counts go by lane, and needsYou beside them.
export interface Summary {
  readonly dot: Dot;
  readonly open: number;
  readonly counts: Board['counts'];
}

export interface Board {
  readonly projects: readonly (Project & Summary)[];
  readonly all: Summary;
  // inUse counts every project, also when the board is filtered to one.
  readonly slots: { readonly inUse: number; readonly total: number };
  readonly columns: {
    readonly needsYou: readonly BoardCard[];
    readonly upNext: readonly BoardCard[];
    readonly running: readonly BoardCard[];
    readonly inPr: readonly BoardCard[];
    readonly merged: readonly BoardCard[];
  };
  // Features merged more than a day before `now`.
  readonly completed: readonly BoardCard[];
  readonly counts: {
    readonly needsYou: number;
    readonly upNext: number;
    readonly running: number;
    readonly inPr: number;
    readonly merged: number;
  };
  readonly warnings: readonly string[];
}

export interface BoardOptions {
  readonly now: Date;
  // Feature ids the worker itself started; every other run is read-only ("started in a terminal").
  readonly workerRuns: ReadonlySet<string>;
  // How many Features may build at once.
  readonly slots?: number;
  // Show only this project; the slots in use are still counted over all of them.
  readonly only?: string;
}
