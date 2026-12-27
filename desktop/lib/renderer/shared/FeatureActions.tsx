// What a card can do about its Feature and those that wait for it: pause one that started although this one is not
// finished, and resume a paused one.
import { useContext } from 'react';
import type { BoardCard, Started } from '../../worker-client/index.js';
import { ActionButton, Buttons, routeOf } from './ActionButton.js';
import { keyOf } from './shown.js';

interface Props {
  readonly card: BoardCard;
  // The size the buttons have where the card stands.
  readonly className: string;
}

// A build of the worker's that is paused already, or has no run on, asks for neither a button nor a line.
function useStarted(card: BoardCard): readonly Started[] {
  const { inTerminal } = useContext(Buttons);
  return (card.started ?? []).filter((s) => s.canPause || inTerminal.has(`${s.project}/${s.fid}`));
}

// Whether the card in its column has buttons of its own: not while its Needs you card has them.
export function useHasActions(card: BoardCard): boolean {
  const { needing } = useContext(Buttons);
  const started = useStarted(card);
  return !needing.has(keyOf(card)) && (started.length > 0 || card.control === 'paused');
}

export function FeatureActions({ card, className }: Props) {
  const shown = useStarted(card);
  if (shown.length === 0 && card.control !== 'paused') return null;
  return (
    <div className="feature-actions">
      {shown.map((s) => (s.canPause
        ? <ActionButton key={s.fid} className={className} label={`Pause ${s.title}`} path={routeOf(s.project, s.fid, 'pause')} />
        : <span key={s.fid} className="feature-note">To pause {s.title}, pause it in its terminal.</span>))}
      {card.control === 'paused' && (
        <ActionButton key="resume" className={className} label="Resume" path={routeOf(card.project, card.fid, 'resume')} />
      )}
    </div>
  );
}
