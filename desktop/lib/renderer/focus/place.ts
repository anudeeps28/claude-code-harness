// Which decision Focus shows. It is kept by its Feature, so that a list that changes does not put another
// one in front.
import { keyOf } from '../shared/shown.js';

export interface Kept {
  // keyOf the Feature whose decision is shown.
  readonly key: string;
  // Where it was in the list, for when it has gone.
  readonly at: number;
}

// The kept decision's place in the list, or the nearest place there is when it has gone; -1 with no decisions.
export function placeOf(cards: readonly { readonly project: string; readonly fid: string }[], kept: Kept | null): number {
  const found = cards.findIndex((card) => keyOf(card) === kept?.key);
  return found >= 0 ? found : Math.min(kept?.at ?? 0, cards.length - 1);
}
