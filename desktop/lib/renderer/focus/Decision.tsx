// One decision that waits for you, with its place in the list (prototype lines 299-317).
import type { BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions } from '../shared/FeatureActions.js';
import { kindName, NeedActions } from '../shared/NeedActions.js';
import { keyOf } from '../shared/shown.js';

export interface DecisionProps {
  readonly card: BoardCard;
  // Its place in the list, from 0.
  readonly at: number;
  readonly count: number;
  readonly onAt: (at: number) => void;
}

export function Decision({ card, at, count, onAt }: DecisionProps) {
  const { need } = card;
  const body = need === null ? card.line : need.body;
  const { status, word } = dotOf(card.dot);
  // Past either end the list starts again at the other.
  const step = (by: number) => onAt((at + by + count) % count);
  return (
    <section className={need === null ? 'decision rise' : `decision decision-${need.kind} rise`} aria-label="Decision">
      <div className="decision-head">
        <Dot status={status} word={word} />
        <span className="decision-kind">{kindName(need)}</span>
        <span className="decision-feature">{card.project} · {card.title}</span>
        <span className="decision-position num">{at + 1} of {count}</span>
        <Button className="decision-step" data-place="decision:previous" aria-label="Previous decision" onClick={() => step(-1)}>‹</Button>
        <Button className="decision-step" data-place="decision:next" aria-label="Next decision" onClick={() => step(1)}>›</Button>
      </div>
      <h2>{need === null ? card.title : need.text}</h2>
      {body !== '' && <p>{body}</p>}
      {need !== null && <NeedActions key={keyOf(card)} card={card} need={need} />}
      <FeatureActions key={`feature:${keyOf(card)}`} card={card} className="need-button" />
    </section>
  );
}
