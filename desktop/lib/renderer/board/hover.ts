// What pointing at a card says about the cards it is linked to by waiting (prototype lines 1866-1872).
import type { BoardCard } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';

export interface Link {
  // The words on a linked card.
  readonly label?: string;
  // Not linked, while other cards are.
  readonly faded: boolean;
}

const NO_LINK: Link = { faded: false };

// The label of each linked card, by project and feature id, never by title.
function labels(cards: readonly BoardCard[], hovered: BoardCard): ReadonlyMap<string, string> {
  const waits = hovered.waitsOn === null ? undefined : keyOf(hovered.waitsOn);
  const blocker = cards.find((c) => keyOf(c) === waits);
  const waiting = cards.filter((c) => c.waitsOn !== null && keyOf(c.waitsOn) === keyOf(hovered));
  const linked: [string, string][] = [
    ...(blocker === undefined ? [] : [[keyOf(blocker), `Blocks ${hovered.title}`] as [string, string]]),
    ...waiting.map((c): [string, string] => [keyOf(c), 'Waits on this']),
  ];
  // The blocker may have no card here; the hovered card still names it.
  const waitsOn = blocker ?? hovered.waitsOn;
  if (linked.length === 0 && waitsOn === null) return new Map();
  const own = waitsOn === null ? `Blocking ${waiting.map((c) => c.title).join(', ')}` : `Waiting on ${waitsOn.title}`;
  return new Map([[keyOf(hovered), own], ...linked]);
}

export function linksOf(cards: readonly BoardCard[], hovered: string | null): (card: BoardCard) => Link {
  const card = cards.find((c) => keyOf(c) === hovered);
  const found = card === undefined ? new Map<string, string>() : labels(cards, card);
  return (each) => {
    if (found.size === 0) return NO_LINK;
    const label = found.get(keyOf(each));
    return label === undefined ? { faded: true } : { label, faded: false };
  };
}
