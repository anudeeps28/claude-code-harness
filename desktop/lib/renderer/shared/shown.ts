// Places the worker's cards on the screen and filters them by project. It decides nothing about a Feature.
import type { Board, BoardCard, Counts, Summary } from '../../worker-client/index.js';

export type ColumnId = 'upNext' | 'running' | 'inPr' | 'merged';

export interface Shown {
  // The chosen project's id, or null for all of them.
  readonly scope: string | null;
  readonly needs: readonly BoardCard[];
  readonly columns: Readonly<Record<ColumnId, readonly BoardCard[]>>;
  // The Features the person parked, which are in no column.
  readonly parked: readonly BoardCard[];
  // The worker's counts of what is shown.
  readonly counts: Counts;
}

export const keyOf = (card: { readonly project: string; readonly fid: string }): string => `${card.project}/${card.fid}`;

// A chosen project the board no longer lists counts as all projects.
export function chosenIn(board: Board, scope: string | null): Summary & { readonly id: string | null } {
  return board.projects.find((p) => p.id === scope) ?? { ...board.all, id: null };
}

export function shownOn(board: Board, scope: string | null): Shown {
  const { id, counts } = chosenIn(board, scope);
  const inScope = (cards: readonly BoardCard[]) => cards.filter((c) => id === null || c.project === id);
  const needs = inScope(board.columns.needsYou);
  // A Feature that needs you is also shown in the column it belongs in.
  const column = (name: ColumnId) => [...inScope(board.columns[name]), ...needs.filter((c) => c.lane === name)];
  return {
    scope: id,
    needs,
    counts,
    parked: inScope(board.columns.parked ?? []),
    columns: { upNext: column('upNext'), running: column('running'), inPr: column('inPr'), merged: column('merged') },
  };
}
