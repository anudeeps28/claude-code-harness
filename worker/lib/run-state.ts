// What the run screen's feature line and agents both say of a Feature, read from its board card, its proof and what the
// worker knows of its own run, never from the card's words, so that neither can disagree with the card.
import type { AtWork } from './at-work.js';
import type { BoardCard } from './board-types.js';
import { isAllIn, isMerged } from './proof.js';
import type { Proof } from './proof.js';
import type { LiveView } from './watchdog.js';

export interface RunState {
  readonly merged: boolean;
  // Merged on the person's Yes, although not every story is there.
  readonly leftOut: boolean;
  // A PR is open, or was merged and git cannot show yet that all it brought is in.
  readonly inPr: boolean;
  // Something works on it now.
  readonly moving: boolean;
  // Why nothing does, where the person or the worker's card says.
  readonly halted: 'paused' | 'parked' | 'stopped' | 'no new step' | null;
  // What it waits for the person with.
  readonly asks: 'question' | 'waiting' | 'planGate' | 'stuck' | 'finished' | null;
}

export interface RunSigns {
  // A parked build that was put back in line: it waits for a slot.
  readonly resumes?: boolean;
  // What the worker's run of it shows beyond its files.
  readonly live?: LiveView | undefined;
  // The sub-agents at work in a run this worker drives; null when it drives none.
  readonly atWork?: readonly AtWork[] | null;
}

function haltedOf({ control, need, dot, stale }: BoardCard, { resumes, live }: RunSigns): RunState['halted'] {
  if (control === 'paused' || control === 'parked') return control;
  if (resumes === true) return 'parked';
  if (live?.kind === 'stuck') return 'no new step';
  // A red card that asks for nothing is a run that has ended.
  if (need === null && dot === 'stuck') return 'stopped';
  return stale ? 'no new step' : null;
}

// A card in Up next has no build on, whatever its stories say (the board's rule for where a card stands): only a run
// the worker drives now, such as a planning run, works on it.
function working(card: BoardCard, { atWork }: RunSigns): boolean {
  if (card.lane === 'upNext') return Array.isArray(atWork);
  return (atWork?.length ?? 0) > 0 || card.dot === 'live' || card.stories.some((s) => s.bar === 'inProgress');
}

export function runState(card: BoardCard, proof: Proof, signs: RunSigns = {}): RunState {
  const halted = haltedOf(card, signs);
  const asks = card.need?.kind ?? null;
  const merged = isMerged(proof);
  return {
    merged,
    leftOut: merged && proof.yes !== undefined && !isAllIn(proof),
    inPr: !merged && (proof.openPr !== null || proof.byLog || card.lane === 'inPr'),
    moving: card.control === 'pausing' || (halted === null && asks === null && working(card, signs)),
    halted,
    asks,
  };
}
