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
}

export interface Board {
  readonly projects: readonly Project[];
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
  // `<project>/<fid>` of each run the worker itself started; every other run is read-only ("started in a terminal").
  readonly workerRuns: ReadonlySet<string>;
}
