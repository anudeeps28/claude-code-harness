// One feature on the board. Opening it is not built yet, so a click says so.
import { useState } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { LinkIcon } from '../shared/icons.js';
import { NOT_YET } from '../shared/NotYet.js';
import { dotOf } from '../shared/dots.js';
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

export function Card(props: CardProps) {
  const { card, link, onPoint } = props;
  const [asked, setAsked] = useState(false);
  const movedClasses = useMovedClasses(card, 'card');
  const { status, word } = dotOf(card.dot);
  const leave = () => {
    setAsked(false);
    onPoint(false);
  };
  return (
    <Button
      className={[classes(props), movedClasses].filter(Boolean).join(' ')}
      data-place={`card:${keyOf(card)}`}
      title={card.readOnly ? card.readOnlyReason ?? undefined : undefined}
      onClick={() => setAsked(true)}
      onMouseEnter={() => onPoint(true)}
      onMouseLeave={leave}
      onFocus={() => onPoint(true)}
      onBlur={leave}
    >
      <span className="board-card-head">
        <Dot status={status} word={word} />
        <span className="board-card-title">{card.title}</span>
      </span>
      <span className="board-card-project">{card.project}</span>
      <StoryBar stories={card.stories} />
      <span className="board-card-line num">{card.line}</span>
      {link.label !== undefined && <span className="board-card-link"><LinkIcon />{link.label}</span>}
      {asked && <span className="board-card-asked" role="status">{NOT_YET}</span>}
    </Button>
  );
}
