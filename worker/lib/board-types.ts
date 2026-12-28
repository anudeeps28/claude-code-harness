// The /api/board shape of worker/README.md's Interface.
import type { Covered } from './finished-file.js';
import type { peekProof, Readings } from './proof.js';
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
  // The text under the title.
  readonly line: string;
  // The column the Feature belongs in, whether or not it needs you.
  readonly lane: Lane;
  // The unfinished Feature it waits on.
  readonly waitsOn: WaitsOn | null;
  readonly need: Need | null;
  readonly [NEEDS_READ]?: boolean;
  readonly [ASK_PENDING]?: boolean;
  readonly [NEED_HELD]?: boolean;
  // The number in Up next, from 1; null for a card that has none.
  readonly position: number | null;
  // null for a card no control has touched; a run that ended by itself and whose processes will not stop is `pausing`.
  readonly control: 'pausing' | 'paused' | 'parked' | null;
  // The run's last message on a "Waiting on you" card.
  readonly lastMessage: string | null;
  // The Features that started although this one, which they wait for, is not finished. Every card of the board has the
  // list; a test that makes a card by hand may leave it out.
  readonly started?: readonly Started[];
}

export interface Started {
  readonly project: string;
  readonly fid: string;
  readonly title: string;
  // A run of this worker can be paused.
  readonly canPause: boolean;
}

export type Lane = 'upNext' | 'running' | 'inPr' | 'merged' | 'completed' | 'parked';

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
// What the question "Is it finished?" on a card was asked about: an answer covers that.
export const ASKED = Symbol('asked');
// The first lookup of the Feature's PRs is on: whether it asks "is it finished?" is not known yet.
export const ASK_PENDING = Symbol('askPending');
// Its stuck need may give way to that question once the lookup is over, so it is not announced yet.
export const NEED_HELD = Symbol('needHeld');

export interface NeedItem {
  readonly id: string;
  readonly kind: Need['kind'];
  // The sentence that announces it: plain text, one line.
  readonly text: string;
}

export interface Need {
  readonly [NEED_ITEMS]?: readonly NeedItem[];
  readonly [ASKED]?: Covered;
  readonly kind: 'question' | 'planGate' | 'stuck' | 'finished' | 'waiting';
  readonly text: string;
  readonly body: string;
  readonly answers: readonly { readonly id: string; readonly label: string; readonly recommended: boolean }[];
  // One lasting id for each open question, plan gate, stuck story, "Is it finished?" or wait of the Feature.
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
    // Features the person parked, which the board shows apart from the four columns.
    readonly parked: readonly BoardCard[];
  };
  // Features merged more than a day before `now`, and those finished without a PR whose task is closed.
  readonly completed: readonly BoardCard[];
  readonly counts: {
    readonly needsYou: number;
    readonly upNext: number;
    readonly running: number;
    readonly inPr: number;
    readonly merged: number;
    readonly parked: number;
  };
  readonly warnings: readonly string[];
}

export interface BoardOptions {
  readonly now: Date;
  // `<project>/<fid>` of each run the worker itself started; every other run is read-only ("started in a terminal").
  readonly workerRuns: ReadonlySet<string>;
  // Show only this project; the slots in use are still counted over all of them.
  readonly only?: string;
  // Make the card of this Feature only, and of those it waits for or that wait for it: no other Feature is looked at.
  readonly of?: string;
  // What a run of the worker shows beyond its files, by `<project>/<fid>`.
  readonly live?: ReadonlyMap<string, LiveView>;
  // The readings of the projects' branches that were made for this board already.
  readonly readings?: Readings;
  // What proves a Feature's work; only a test that gives the answers by hand sets it.
  readonly prove?: typeof peekProof;
  // What waits and what holds a slot; without it nothing waits, and the slots in use are the started Features.
  readonly upNext?: UpNextView;
}
