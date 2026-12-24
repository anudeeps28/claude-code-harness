// The Focus screen: the headline, one decision at a time, what is running and what happened
// (prototype lines 293-366).
import { useEffect, useState } from 'react';
import type { Board, BoardCard } from '../../worker-client/index.js';
import { kindName } from '../shared/NeedActions.js';
import { keyOf, shownOn } from '../shared/shown.js';
import { Decision } from './Decision.js';
import { headline } from './headline.js';
import { type Kept, placeOf } from './place.js';
import { RunningList } from './RunningList.js';
import { SinceYouLeft } from './SinceYouLeft.js';
import './focus.css';

export interface FocusProps {
  readonly board: Board;
  // The worker's address.
  readonly address: string | undefined;
  // Goes up with every event of the worker's stream.
  readonly revision: number;
  readonly scope: string | null;
  // The decision last shown; null before the first.
  readonly kept: Kept | null;
  readonly onKeep: (kept: Kept | null) => void;
  readonly onOpen: (run: string) => void;
}

// What a screen reader is told after a move.
const spoken = ({ project, title, need }: BoardCard, at: number, count: number): string =>
  `${at + 1} of ${count}. ${kindName(need)}, ${project} · ${title}. ${need === null ? title : need.text}`;

export function Focus({ board, address, revision, scope, kept, onKeep, onOpen }: FocusProps) {
  const shown = shownOn(board, scope);
  const count = shown.needs.length;
  const place = placeOf(shown.needs, kept);
  const card = shown.needs[place];
  const key = card === undefined ? undefined : keyOf(card);
  // What is in front is what is kept, also when it got there because the one before it had gone.
  useEffect(() => {
    if (key !== kept?.key || (key !== undefined && place !== kept?.at)) {
      onKeep(key === undefined ? null : { key, at: place });
    }
  }, [key, place, kept, onKeep]);
  // What was said on the last move, as said then: a board that changes by itself says nothing new.
  const [said, setSaid] = useState<{ readonly key: string; readonly words: string }>();
  const move = (to: number) => {
    const next = shown.needs[to];
    if (next === undefined) return;
    setSaid({ key: keyOf(next), words: spoken(next, to, count) });
    onKeep({ key: keyOf(next), at: to });
  };
  return (
    <div className="focus">
      <h1>{headline(count)}</h1>
      {card === undefined
        ? <div className="focus-empty rise">Nothing is waiting on you. You&apos;ll get a ping when something comes up.</div>
        : <Decision card={card} at={place} count={count} onAt={move} />}
      <p className="sr-only" role="status">{said !== undefined && said.key === key ? said.words : ''}</p>
      <div className="focus-lower">
        <RunningList cards={shown.columns.running} slots={board.slots} onOpen={onOpen} />
        <SinceYouLeft address={address} project={shown.scope} revision={revision} />
      </div>
    </div>
  );
}
