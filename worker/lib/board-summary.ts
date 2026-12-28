// The worst dot, the open count and the counts by lane of a set of cards, and the slots in use.
import type { Column, Placed } from './board-classify.js';
import type { Dot, Lane, Summary } from './board-types.js';

// The most urgent first; a set with no card is done.
const URGENCY: readonly Dot[] = ['stuck', 'ask', 'live', 'pr', 'hollow', 'done'];

export function summarize(placed: readonly Placed[]): Summary {
  const inColumn = (column: Column): number => placed.filter((p) => p.column === column).length;
  const inLane = (lane: Lane): number => placed.filter((p) => p.card.lane === lane).length;
  return {
    dot: URGENCY.find((dot) => placed.some((p) => p.card.dot === dot)) ?? 'done',
    open: placed.filter((p) => p.card.lane !== 'merged' && p.card.lane !== 'completed').length,
    counts: {
      needsYou: inColumn('needsYou'),
      upNext: inLane('upNext'),
      running: inLane('running'),
      inPr: inLane('inPr'),
      merged: inLane('merged'),
      parked: inColumn('parked'),
    },
  };
}

// For a board made without the worker's own count (up-next-view.ts): a started, unfinished Feature holds a slot. The
// number may be above the total.
export function slotsInUse(placed: readonly Placed[]): number {
  return placed.filter((p) => p.card.lane === 'running').length;
}
