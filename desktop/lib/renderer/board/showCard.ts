// The card of a clicked notification. Electron puts "card=<project>/<fid>" after the "#" of the page's address;
// the page takes it out again, so that a reload does not come back to it. That text is not trusted.
import { useEffect, useLayoutEffect, useState } from 'react';
import type { Board, BoardCard } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';
import type { Pointed } from './moved.js';

const SHOWN_MS = 4_400;
// Far longer than any project and Feature id together.
const NAME_LIMIT = 600;

interface Asked {
  readonly name: string;
}

// The card the address names, taken out of it; null when it names none.
function takeCard(): string | null {
  const told = new URLSearchParams(window.location.hash.slice(1));
  const name = told.get('card');
  if (name === null) return null;
  told.delete('card');
  window.history.replaceState(window.history.state, '', `#${told.toString()}`);
  // The name is only compared with those of the board's cards.
  return name.length <= NAME_LIMIT ? name : null;
}

// Each click is a request of its own, also for the same card.
function useAskedCard() {
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => {
    const read = () => {
      const name = takeCard();
      if (name !== null) setAsked({ name });
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return [asked, () => setAsked(null)] as const;
}

// Scrolls to the card, gives it the keyboard and marks it for a while.
function useOutline(target: Pointed | null, done: () => void): void {
  useLayoutEffect(() => {
    if (target === null) return undefined;
    const place = `${target.place}:${target.key}`;
    const found = Array.from(document.querySelectorAll<HTMLElement>('[data-place]'))
      .find((element) => element.getAttribute('data-place') === place);
    found?.scrollIntoView?.({ block: 'center' });
    found?.focus({ preventScroll: true });
    const timer = setTimeout(done, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [target]);
}

// `reveal` brings the Board to the front; its card is undefined when the board has none of that name. Waits for
// the board. Returns the card to outline.
export function useShownCard(board: Board | undefined, reveal: (card: BoardCard | undefined) => void): Pointed | null {
  const [asked, answered] = useAskedCard();
  const [target, setTarget] = useState<Pointed | null>(null);
  useEffect(() => {
    if (asked === null || board === undefined) return;
    const named = (card: BoardCard) => keyOf(card) === asked.name;
    // One that needs you has its own card there; a need settled meanwhile leaves the one in its column.
    const needing = board.columns.needsYou.find(named);
    const card = needing ?? Object.values(board.columns).flat().find(named);
    reveal(card);
    setTarget(card === undefined ? null : { key: asked.name, place: needing === undefined ? 'card' : 'need' });
    answered();
  }, [asked, board]);
  useOutline(target, () => setTarget(null));
  return target;
}
