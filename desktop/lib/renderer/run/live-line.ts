// The last line of the session: what the run is doing now, or that the person holds it (prototype lines 2002-2018).
import type { BoardCard, FeatureDetail } from '../../worker-client/index.js';

export interface Live {
  readonly words: string;
  readonly moving: boolean;
}

export function liveLine(card: BoardCard | null, { featureLine }: FeatureDetail): Live | null {
  if (card === null) return null;
  if (card.control === 'paused') return { words: 'Paused by you. Resume carries on from there.', moving: false };
  if (card.control === 'parked') return { words: 'Parked by you. Its slot is free.', moving: false };
  // The run bar's pill has the worker's own words; the line says them as something going on.
  if (card.control === 'pausing') return { words: `${card.status.replace(' · ', ': ')} …`, moving: true };
  const at = featureLine.find((entry) => entry.state === 'live');
  if (card.need !== null || (at === undefined && card.dot !== 'live')) return null;
  return { words: `${at?.sub || 'working'} …`, moving: true };
}
