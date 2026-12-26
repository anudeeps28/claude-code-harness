// The /api/board shape of worker/README.md's Interface.
import type { Project } from './projects.js';
import type { UpNextView } from './up-next-view.js';
import type { LiveView } from './watchdog.js';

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
  // The number in Up next, from 1; null for a card that has none.
  readonly position: number | null;
  // null for a card no control has touched; a run that ended by itself and whose processes will not stop is `pausing`.
  readonly control: 'pausing' | 'paused' | 'parked' | null;
  // The run's last message on a "Waiting on you" card.
  readonly lastMessage: string | null;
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
  // Features merged more than a day before `now`, and those finished without a PR whose task is closed.
  readonly completed: readonly BoardCard[];
  readonly counts: {
    readonly needsYou: number;
    readonly upNext: number;
    readonly running: number;
    readonly inPr: number;
    readonly merged: number;
  };
  readonly slots: { readonly inUse: number; readonly total: number };
  readonly warnings: readonly string[];
}

export interface BoardOptions {
  readonly now: Date;
  // `<project>/<fid>` of each run the worker itself started; every other run is read-only ("started in a terminal").
  readonly workerRuns: ReadonlySet<string>;
  // What a run of the worker shows beyond its files, by `<project>/<fid>`.
  readonly live?: ReadonlyMap<string, LiveView>;
  // What waits and what holds a slot; absent means nothing does.
  readonly upNext?: UpNextView;
}
