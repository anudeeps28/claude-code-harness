// One decision that waits for you. Opening it is a later story.
import type { BoardCard } from '../../worker-client/index.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions } from '../shared/FeatureActions.js';
import { kindName, NeedActions } from '../shared/NeedActions.js';
import { NotYet } from '../shared/NotYet.js';
import { useMovedClasses } from './moved.js';
import { keyOf } from '../shared/shown.js';

// A card the worker says needs you, without saying what for, still shows with its line.
export function NeedCard({ card }: { readonly card: BoardCard }) {
  const { need } = card;
  const { status, word } = dotOf(card.dot);
  const classes = [need === null ? 'need' : `need need-${need.kind}`, useMovedClasses(card, 'need')].filter(Boolean).join(' ');
  return (
    <article className={classes} data-place={`need:${keyOf(card)}`} tabIndex={-1}>
      <div className="need-head">
        <Dot status={status} word={word} />
        <span className="need-kind">{kindName(need)}</span>
        <span className="need-project">{card.project}</span>
      </div>
      <NotYet className="need-name">{card.title}</NotYet>
      {(need?.kind === 'question' || need?.kind === 'finished') && <span className="need-ask">{need.text}</span>}
      <p className="need-body">{need === null ? card.line : need.body}</p>
      {need !== null && <NeedActions card={card} need={need} />}
      <FeatureActions card={card} className="need-button" />
    </article>
  );
}
