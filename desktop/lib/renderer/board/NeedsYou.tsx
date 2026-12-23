// The decisions that wait for you, or the box that says there are none.
import type { BoardCard } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';
import { NeedCard } from './NeedCard.js';

export function NeedsYou({ cards }: { readonly cards: readonly BoardCard[] }) {
  return (
    <section className="needs" aria-label="Needs you">
      <h2>Needs you</h2>
      {cards.length === 0 && <div className="needs-empty">Nothing needs you. Everything is moving.</div>}
      <div className="needs-grid">
        {cards.map((card) => <NeedCard key={keyOf(card)} card={card} />)}
      </div>
    </section>
  );
}
