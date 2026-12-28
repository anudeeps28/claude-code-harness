// The word and colour of the run bar's status pill (prototype lines 2090-2101), from the Feature's board card.
import type { BoardCard } from '../../worker-client/index.js';

export type Tone = 'ask' | 'bad' | 'live' | 'pr' | 'done' | 'wait';

export interface Pill {
  readonly words: string;
  readonly tone: Tone;
}

// The worker's own words where the pill shows them.
const RESUMES = 'Resumes at the next free slot';
const NO_PR = 'Finished, no PR';
const PAUSING = 'Pausing';
const HOLDS = 'holds a slot';
const STOPPED = 'Stopped before it finished';

const pill = (words: string, tone: Tone): Pill => ({ words, tone });

function controlled({ control, status }: BoardCard): Pill | null {
  if (status.startsWith(RESUMES)) return pill(RESUMES, 'wait');
  if (control === 'parked') return pill('Parked by you', 'wait');
  if (control === 'paused') return pill('Paused', 'wait');
  if (control !== 'pausing') return null;
  return pill(status.slice(Math.max(0, status.indexOf(PAUSING))), 'ask');
}

// A run that is quiet or has ended, and asks for nothing: the card's own words, up to what it adds to them. Such a run
// is not building, and only what asks is stuck. A red one that keeps its slot ended before it finished, though its
// card may begin with something else, such as its PR.
function silent({ need, dot, stale, status }: BoardCard): Pill | null {
  if (need !== null || (dot !== 'stuck' && stale !== true)) return null;
  const parts = status.split(' · ');
  if (dot !== 'stuck') return pill(parts[0] as string, 'wait');
  return pill(parts.includes(HOLDS) ? STOPPED : (parts[0] as string), 'bad');
}

export function pillOf(card: BoardCard): Pill {
  const held = controlled(card) ?? silent(card);
  if (held !== null) return held;
  if (card.need !== null && card.need.kind !== 'stuck') return pill('Waiting on you', 'ask');
  if (card.need !== null) return pill('Stuck', 'bad');
  if (card.lane === 'inPr') return pill('PR open · watching', 'pr');
  if (card.lane === 'merged' || card.lane === 'completed') {
    return card.line.startsWith(NO_PR) ? pill(NO_PR, 'wait') : pill('Merged', 'done');
  }
  if (card.dot === 'ask') return pill('Waiting on you', 'ask');
  return card.dot === 'live' ? pill('Building', 'live') : pill('Waiting', 'wait');
}
