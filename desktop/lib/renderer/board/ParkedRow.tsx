// The Features the person parked, below the four columns: each with its stories, its Resume and what else its card can do.
// The words are the worker's. With none, there is no row.
import type { BoardCard } from '../../worker-client/index.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions } from '../shared/FeatureActions.js';
import { keyOf } from '../shared/shown.js';
import { StoryBar } from '../shared/StoryBar.js';
import { useMovedClasses } from './moved.js';

function ParkedEntry({ card }: { readonly card: BoardCard }) {
  const classes = ['parked-entry', useMovedClasses(card, 'card')].filter(Boolean).join(' ');
  return (
    <article className={classes} data-place={`card:${keyOf(card)}`} tabIndex={-1} aria-label={`${card.title}, ${card.project}`}>
      <Dot {...dotOf(card.dot)} />
      <div className="parked-words">
        <span className="parked-head">
          <span className="parked-name">{card.title}</span>
          <span className="parked-project">{card.project}</span>
        </span>
        <StoryBar stories={card.stories} />
        <span className="parked-line num">{card.line}</span>
      </div>
      <FeatureActions card={card} className="card-button" />
    </article>
  );
}

export function ParkedRow({ cards }: { readonly cards: readonly BoardCard[] }) {
  if (cards.length === 0) return null;
  return (
    <section className="parked" aria-label="Parked">
      <h2>Parked</h2>
      <div className="parked-grid">
        {cards.map((card) => <ParkedEntry key={keyOf(card)} card={card} />)}
      </div>
    </section>
  );
}
