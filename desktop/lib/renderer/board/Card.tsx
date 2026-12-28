// One feature on the board. Opening it is not built yet, so a click says so. Its buttons stand in its frame,
// beside its own button, never inside it.
import { useState } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { LinkIcon } from '../shared/icons.js';
import { NOT_YET } from '../shared/NotYet.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions, useHasActions } from '../shared/FeatureActions.js';
import type { Link } from './hover.js';
import { useMovedClasses } from './moved.js';
import { keyOf } from '../shared/shown.js';
import { StoryBar } from '../shared/StoryBar.js';

export interface CardProps {
  readonly card: BoardCard;
  readonly link: Link;
  // The pointer or the keyboard is on the card, or has left it.
  readonly onPoint: (on: boolean) => void;
}

function classes({ card, link }: CardProps): string {
  return [
    'board-card',
    `board-card-${card.dot}`,
    card.lane === 'merged' ? 'board-card-merged' : '',
    link.label === undefined ? '' : 'is-linked',
    link.faded ? 'is-faded' : '',
  ].filter(Boolean).join(' ');
}

// The number in Up next: drawn as a bare digit, and read out in words.
function Position({ at }: { readonly at: number }) {
  return (
    <>
      <span className="board-card-position num" aria-hidden="true">{at}</span>
      <span className="sr-only">Number {at} in Up next</span>
    </>
  );
}

export function Card(props: CardProps) {
  const { card, link, onPoint } = props;
  const [asked, setAsked] = useState(false);
  const movedClasses = useMovedClasses(card, 'card');
  const { status, word } = dotOf(card.dot);
  const leave = () => {
    setAsked(false);
    onPoint(false);
  };
  const framed = useHasActions(card);
  const look = [classes(props), movedClasses].filter(Boolean).join(' ');
  return (
    // With no buttons the wrapper takes no box and the card's button is the card. With some, the wrapper is the
    // card and holds the button and them. It stays in both, so that the button is never drawn anew.
    <div
      className={framed ? `${look} board-framed` : 'board-slot'}
      onMouseEnter={() => onPoint(true)}
      onMouseLeave={leave}
      onFocus={() => onPoint(true)}
      onBlur={leave}
    >
      <Button
        className={framed ? 'board-card' : look}
        data-place={`card:${keyOf(card)}`}
        title={card.readOnly ? card.readOnlyReason ?? undefined : undefined}
        onClick={() => setAsked(true)}
      >
        <span className="board-card-head">
          <Dot status={status} word={word} />
          <span className="board-card-title">{card.title}</span>
          {typeof card.position === 'number' && <Position at={card.position} />}
        </span>
        <span className="board-card-project">{card.project}</span>
        <StoryBar stories={card.stories} />
        <span className="board-card-line num">{card.line}</span>
        {link.label !== undefined && <span className="board-card-link"><LinkIcon />{link.label}</span>}
        {asked && <span className="board-card-asked" role="status">{NOT_YET}</span>}
      </Button>
      {framed && <FeatureActions card={card} className="card-button" />}
    </div>
  );
}
