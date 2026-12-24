// The cards that have just moved: a card that changed its lane, came to need you or stopped needing you, or is new
// to the board. Nothing is marked on the first board, or on the first after there was none.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Board } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';

const MARK_MS = 4_400;

interface Held {
  readonly board: Board | undefined;
  // Each card's place on that board.
  readonly places: ReadonlyMap<string, string>;
  // Each marked card, with the number of the move that marked it.
  readonly marks: ReadonlyMap<string, number>;
  readonly moves: number;
}

function placesOf(board: Board): ReadonlyMap<string, string> {
  const needs = new Set(board.columns.needsYou.map(keyOf));
  const cards = Object.values(board.columns).flat();
  return new Map(cards.map((card) => [keyOf(card), `${card.lane}/${needs.has(keyOf(card))}`]));
}

function follow(held: Held, board: Board | undefined): Held {
  if (board === undefined) return { board, places: new Map(), marks: new Map(), moves: held.moves };
  const places = placesOf(board);
  if (held.board === undefined) return { board, places, marks: new Map(), moves: held.moves };
  const moved = [...places].filter(([key, place]) => held.places.get(key) !== place).map(([key]) => key);
  if (moved.length === 0) return { ...held, board, places };
  const moves = held.moves + 1;
  return { board, places, moves, marks: new Map([...held.marks, ...moved.map((key): [string, number] => [key, moves])]) };
}

const NONE: Held = { board: undefined, places: new Map(), marks: new Map(), moves: 0 };

// Every card marked now with the number of its move, each for 4.4 s of its own.
function useMoves(board: Board | undefined): ReadonlyMap<string, number> {
  const [held, setHeld] = useState(() => follow(NONE, board));
  // Followed during the render, so that a card is never drawn in its new place without its mark.
  if (held.board !== board) setHeld(follow(held, board));

  const timers = useRef(new Map<string, { readonly move: number; readonly timer: ReturnType<typeof setTimeout> }>());
  useEffect(() => {
    for (const [key, move] of held.marks) {
      const set = timers.current.get(key);
      if (set?.move === move) continue;
      clearTimeout(set?.timer);
      const timer = setTimeout(() => setHeld((now) => (
        now.marks.get(key) === move ? { ...now, marks: new Map([...now.marks].filter(([k]) => k !== key)) } : now
      )), MARK_MS);
      timers.current.set(key, { move, timer });
    }
  }, [held.marks]);
  useEffect(() => {
    const running = timers.current;
    return () => {
      running.forEach(({ timer }) => clearTimeout(timer));
      running.clear();
    };
  }, []);

  return held.marks;
}

// The card a clicked notification is about: its Needs-you card, or the one in its column.
export interface Pointed {
  readonly key: string;
  readonly place: 'need' | 'card';
}

export interface Marks {
  readonly pointed?: Pointed | null;
  // Outlined as just moved.
  readonly moved: ReadonlySet<string>;
  // Of those, the ones that also play the rise.
  readonly rising: ReadonlySet<string>;
}

export const MovedCards = createContext<Marks>({ moved: new Set(), rising: new Set() });

// The classes of a card that has just moved: the blue outline, and the rise of tokens.css.
export function useMovedClasses(
  card: { readonly project: string; readonly fid: string }, place: Pointed['place'],
): string {
  const { moved, rising, pointed } = useContext(MovedCards);
  const key = keyOf(card);
  const outlined = moved.has(key) || (pointed?.key === key && pointed.place === place);
  return [outlined ? 'is-moved' : '', rising.has(key) ? 'rise' : ''].filter(Boolean).join(' ');
}

// `view` names what is in front. A card drawn again because that changed keeps its outline and does not rise again.
export function useMarks(board: Board | undefined, view: string): Marks {
  const moves = useMoves(board);
  const [held, setHeld] = useState({ view, settled: new Map() as ReadonlyMap<string, number> });
  if (held.view !== view) setHeld({ view, settled: moves });
  const keys = [...moves.keys()];
  return { moved: new Set(keys), rising: new Set(keys.filter((key) => held.settled.get(key) !== moves.get(key))) };
}
