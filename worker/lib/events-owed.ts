// What a flush owes the clients: its own target's cards, plus every other card that differs from the baseline and is not
// waiting for its own flush. Each card goes out with its own kind: `feature` (it has a tasks/features/<fid>/ folder) or `issue`.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, BoardCard } from './board-types.js';
import type { Project } from './projects.js';

export type Target =
  | { readonly kind: 'feature'; readonly project: string; readonly fid: string }
  | { readonly kind: 'story'; readonly project: string; readonly sid: string }
  | { readonly kind: 'issue'; readonly project: string; readonly id: string }
  // Everything under the project's tasks/ may have changed (the watcher's "tasks/ is back" change).
  | { readonly kind: 'project'; readonly project: string };

export interface Located {
  readonly column: string;
  readonly card: BoardCard;
}

export interface Owed {
  readonly key: string;
  readonly text: string;
  readonly state: string;
}

export function locate(board: Board): readonly Located[] {
  const columns = Object.entries(board.columns).flatMap(([column, cards]) => cards.map((card) => ({ column, card })));
  return [...columns, ...board.completed.map((card) => ({ column: 'completed', card }))];
}

// The card a target is about: the Feature's, the Feature that lists the story, or the one whose fid is the issue's id.
function find(located: readonly Located[], target: Target): Located | undefined {
  return located.find(({ card }) => {
    if (card.project !== target.project) return false;
    if (target.kind === 'feature') return card.fid === target.fid;
    if (target.kind === 'story') return card.stories.some((s) => s.sid === target.sid);
    if (target.kind === 'issue') return card.fid === target.id;
    return false;
  });
}

// Every card a target is about (the project refresh: all the project's cards).
function cardsOf(located: readonly Located[], target: Target): readonly Located[] {
  if (target.kind === 'project') return located.filter((e) => e.card.project === target.project);
  const hit = find(located, target);
  return hit === undefined ? [] : [hit];
}

export const cardKey = (card: { readonly project: string; readonly fid: string }): string => `${card.project}/${card.fid}`;
const stateOf = ({ column, card }: Located): string => JSON.stringify({ column, card });

// The cards the targets are about.
export function keysOf(located: readonly Located[], targets: readonly Target[]): ReadonlySet<string> {
  return new Set(targets.flatMap((t) => cardsOf(located, t)).map((e) => cardKey(e.card)));
}

export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function hasFeatureFolder(projects: readonly Project[], card: BoardCard): boolean {
  const project = projects.find((p) => p.id === card.project);
  if (project === undefined) return false;
  try {
    return fs.statSync(path.join(project.path, 'tasks', 'features', card.fid)).isDirectory();
  } catch {
    return false;
  }
}

function owedOf(entry: Located, projects: readonly Project[]): Owed {
  const { column, card } = entry;
  const state = stateOf(entry);
  if (hasFeatureFolder(projects, card)) {
    return { key: cardKey(card), state, text: frame('feature', { project: card.project, fid: card.fid, column, card }) };
  }
  return { key: cardKey(card), state, text: frame('issue', { project: card.project, id: card.fid, card }) };
}

// The state of every card on the board, as the diff baseline; a card that left the board is not in it.
export function snapshotOf(located: readonly Located[]): Map<string, string> {
  return new Map(located.map((entry): [string, string] => [cardKey(entry.card), stateOf(entry)]));
}

export function boardFrame(board: Board): string {
  return frame('board', board);
}

// The cards this flush sends: its own target's, then every other card whose state differs from `known`, except one that
// a pending debounce will flush itself. Only what differs from `known` is returned.
export function owedAfter(
  located: readonly Located[],
  target: Target,
  pending: readonly Target[],
  projects: readonly Project[],
  known: ReadonlyMap<string, string>,
): Owed[] {
  const own = cardsOf(located, target);
  const waiting = new Set(pending.flatMap((t) => cardsOf(located, t)));
  const others = located.filter((e) => !own.includes(e) && !waiting.has(e));
  return [...own, ...others].map((e) => owedOf(e, projects)).filter((o) => known.get(o.key) !== o.state);
}
