// One decision that waits for you. Its name opens the Feature's run.
import { useContext } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { FeatureActions } from '../shared/FeatureActions.js';
import { kindName, NeedActions } from '../shared/NeedActions.js';
import { Button } from '../shared/Button.js';
import { OpenRun } from '../shared/openRun.js';
import { useMovedClasses } from './moved.js';
import { keyOf } from '../shared/shown.js';

// The kinds whose words are the thing asked.
const ASKS: ReadonlySet<string> = new Set(['question', 'finished', 'waiting']);

// A card the worker says needs you, without saying what for, still shows with its line.
export function NeedCard({ card }: { readonly card: BoardCard }) {
  const { need } = card;
  const openRun = useContext(OpenRun);
  const body = need === null ? card.line : need.body;
  const { status, word } = dotOf(card.dot);
  const classes = [need === null ? 'need' : `need need-${need.kind}`, useMovedClasses(card, 'need')].filter(Boolean).join(' ');
  return (
    <article className={classes} data-place={`need:${keyOf(card)}`} tabIndex={-1}>
      <div className="need-head">
        <Dot status={status} word={word} />
        <span className="need-kind">{kindName(need)}</span>
        <span className="need-project">{card.project}</span>
      </div>
      <Button className="need-name" data-place={`name:${keyOf(card)}`} onClick={() => openRun(keyOf(card))}>{card.title}</Button>
      {need !== null && ASKS.has(need.kind) && <span className="need-ask">{need.text}</span>}
      {body !== '' && <p className="need-body">{body}</p>}
      {need !== null && <NeedActions card={card} need={need} />}
      <FeatureActions card={card} className="need-button" />
    </article>
  );
}
