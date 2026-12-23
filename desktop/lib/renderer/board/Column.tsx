// One column of the board: its title, count, hint and cards.
import type { BoardCard } from '../../worker-client/index.js';
import { Card } from './Card.js';
import { keyOf } from '../shared/shown.js';
import type { Link } from './hover.js';

export interface ColumnProps {
  readonly title: string;
  // The dot beside the title.
  readonly dot: string;
  readonly hint: string;
  readonly empty: string;
  readonly cards: readonly BoardCard[];
  readonly linkOf: (card: BoardCard) => Link;
  readonly onPoint: (key: string | null) => void;
}

export function Column({ title, dot, hint, empty, cards, linkOf, onPoint }: ColumnProps) {
  return (
    <div className="column" role="group" aria-label={title}>
      <div className="column-head">
        <span className="column-title"><span className={`dot ${dot}`} aria-hidden="true" />{title}</span>
        <span className="column-count num">{cards.length}</span>
      </div>
      <span className="column-hint num">{hint}</span>
      {cards.length === 0 && <span className="column-empty">{empty}</span>}
      {cards.map((card) => (
        <Card
          key={keyOf(card)}
          card={card}
          link={linkOf(card)}
          onPoint={(on) => onPoint(on ? keyOf(card) : null)}
        />
      ))}
    </div>
  );
}
