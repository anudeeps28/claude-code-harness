// The Features the person parked, below the four columns: each with its stories, its Resume and what else its card can do.
// The words are the worker's. With none, there is no row. A click on an entry opens its run.
import { type MouseEvent, useContext } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { OpenRun } from '../shared/openRun.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions } from '../shared/FeatureActions.js';
import { keyOf } from '../shared/shown.js';
import { StoryBar } from '../shared/StoryBar.js';
import { useMovedClasses } from './moved.js';

function ParkedEntry({ card }: { readonly card: BoardCard }) {
  const classes = ['parked-entry', useMovedClasses(card, 'card')].filter(Boolean).join(' ');
  const openRun = useContext(OpenRun);
  const open = () => openRun(keyOf(card));
  // Anywhere on the entry but its own buttons.
  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest('.feature-actions') === null) open();
  };
  return (
    <article
      className={classes}
      data-place={`card:${keyOf(card)}`}
      tabIndex={-1}
      aria-label={`${card.title}, ${card.project}`}
      onClick={onClick}
    >
      <Dot {...dotOf(card.dot)} />
      <div className="parked-words">
        <span className="parked-head">
          {/* The way in for the keyboard and a screen reader; its click is the entry's. */}
          <Button className="parked-name" data-place={`name:${keyOf(card)}`}>{card.title}</Button>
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
