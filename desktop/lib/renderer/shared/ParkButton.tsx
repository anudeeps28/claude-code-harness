// Park: the worker ends the build and frees its slot. Where that cannot be done the button is off, keeps the keyboard
// and says why beside it.
import { useId } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { ActionButton, routeOf } from './ActionButton.js';
import { Button } from './Button.js';
import { WORKER_WORDS } from './worker-words.js';

// The worker's documented words for a stopped card. Any other build that is paused, stuck or quiet holds its slot.
const hasNoSlot = (line: string): boolean => line.includes(WORKER_WORDS.stopped) && !line.includes(WORKER_WORDS.holds);

function whyNot({ readOnly, line }: BoardCard): string | null {
  if (readOnly) return 'It is built in a terminal, so it cannot be parked here.';
  return hasNoSlot(line) ? 'It holds no slot, so there is no slot to free.' : null;
}

interface Props {
  readonly card: BoardCard;
  readonly label: string;
  readonly className: string;
}

export function ParkButton({ card, label, className }: Props) {
  const id = useId();
  const why = whyNot(card);
  if (why === null) return <ActionButton className={className} label={label} path={routeOf(card.project, card.fid, 'park')} />;
  return (
    <>
      <Button className={className} aria-disabled title={why} aria-describedby={id}>{label}</Button>
      <span id={id} className="feature-note">{why}</span>
    </>
  );
}
