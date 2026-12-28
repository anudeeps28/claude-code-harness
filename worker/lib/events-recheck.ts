// What the event stream's clients have been told of the board, and the once-a-minute check against it: a merge in git,
// a run gone quiet or an ageing time changes the board without any watched file changing.
import type { Board } from './board-types.js';
import { cardKey, locate, snapshotOf } from './events-owed.js';
import type { Owed } from './events-owed.js';

export const RECHECK_MS = 60000;

// Everything on the board but its cards.
const restOf = (board: Board): string =>
  JSON.stringify([board.projects, board.all, board.slots, board.counts, board.warnings]);

export function createSent() {
  let cards: ReadonlyMap<string, string> = new Map();
  let projects: readonly string[] = [];
  let rest = '';

  const keepRest = (board: Board): void => {
    projects = board.projects.map((p) => p.id);
    rest = restOf(board);
  };
  // A card or a project that was told of is not on the board any more.
  const gone = (board: Board): boolean => {
    const present = new Set(locate(board).map((e) => cardKey(e.card)));
    const listed = new Set(board.projects.map((p) => p.id));
    return projects.some((id) => !listed.has(id)) || [...cards.keys()].some((key) => !present.has(key));
  };

  return {
    cards: (): ReadonlyMap<string, string> => cards,
    gone,
    differs(board: Board): boolean {
      if (gone(board) || restOf(board) !== rest) return true;
      return [...snapshotOf(locate(board))].some(([key, state]) => cards.get(key) !== state);
    },
    // Card events went out. The rest of the board is taken as known too: a client asks for the board after them.
    advance(board: Board, owed: readonly Owed[]): void {
      if (owed.length === 0) return;
      cards = new Map([...cards, ...owed.map((o): [string, string] => [o.key, o.state])]);
      keepRest(board);
    },
    // The whole board goes out. A card in `waiting` has its own flush to come, and stays owed to it.
    replace(board: Board, waiting: ReadonlySet<string>): void {
      const next = [...snapshotOf(locate(board))].flatMap(([key, state]): [string, string][] => {
        if (!waiting.has(key)) return [[key, state]];
        const before = cards.get(key);
        return before === undefined ? [] : [[key, before]];
      });
      cards = new Map(next);
      keepRest(board);
    },
    // The first client seeds what is known; a later one only adds cards it lacks, so a card another client is still
    // owed (its flush pending) stays owed.
    join(board: Board, first: boolean): void {
      const snapshot = snapshotOf(locate(board));
      cards = first ? snapshot : new Map([...snapshot, ...cards]);
      if (first) keepRest(board);
    },
  };
}

// Runs `check` once a minute, never twice at a time.
export function startRecheck(check: () => Promise<void>): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    check()
      .catch((error: unknown) => console.warn(`events: the minute check: ${(error as Error).message}`))
      .finally(() => {
        running = false;
      });
  }, RECHECK_MS);
  timer.unref?.();
  return timer;
}
