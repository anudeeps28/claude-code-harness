// What is being built, one row a Feature (prototype lines 344-352). A row asks the app to open its run.
import { useContext } from 'react';
import type { Board, BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { OpenRun } from '../shared/openRun.js';
import { keyOf } from '../shared/shown.js';
import { StoryBar } from '../shared/StoryBar.js';

export interface RunningListProps {
  readonly cards: readonly BoardCard[];
  // Over all projects, as the worker counts them.
  readonly slots: Board['slots'];
}

function Row({ card }: { readonly card: BoardCard }) {
  const openRun = useContext(OpenRun);
  return (
    <Button
      className="running-row"
      data-place={`row:${keyOf(card)}`}
      title={card.readOnly ? card.readOnlyReason ?? undefined : undefined}
      onClick={() => openRun(keyOf(card))}
    >
      <Dot {...dotOf(card.dot)} />
      <span className="running-words">
        <span className="running-name">{card.title}</span>
        <span className="running-note num">{card.project} · {card.line}</span>
      </span>
      <StoryBar stories={card.stories} />
    </Button>
  );
}

export function RunningList({ cards, slots }: RunningListProps) {
  return (
    <section className="running" aria-label="Running">
      <h2 className="num">Running · {slots.inUse} of {slots.total} slots</h2>
      {cards.map((card) => <Row key={keyOf(card)} card={card} />)}
    </section>
  );
}
