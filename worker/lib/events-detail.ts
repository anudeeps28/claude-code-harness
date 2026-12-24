// Which Features' detail files have changed, for the `detail` event. Only stamps are compared (modified time and
// size): no file is read, no symbolic link is followed, and the heartbeat counts for nothing.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, BoardCard } from './board-types.js';
import { ID_PATTERN } from './common.js';
import { cardKey, locate } from './events-owed.js';
import type { Target } from './events-owed.js';
import { checkedFolder } from './feature-file.js';

const DETAIL_FILES = ['feature-state.md', 'progress.log', 'claim.md', 'questions.json', 'plan.md', 'phase.md'];
const PLAN_COPY = /^plan\.v\d+\.md$/;

// Empty for a missing file; any other failure is its code, so that a file that stops being readable counts as changed.
function failed(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code ?? 'ERROR';
  return code === 'ENOENT' ? '' : code;
}

function stampOf(file: string): string {
  try {
    const info = fs.lstatSync(file, { bigint: true });
    return `${info.mtimeNs}:${info.size}`;
  } catch (error) {
    return failed(error);
  }
}

function listed(dir: string): readonly string[] {
  try {
    return fs.readdirSync(dir).filter((name) => PLAN_COPY.test(name)).sort();
  } catch (error) {
    return [(error as NodeJS.ErrnoException).code ?? 'ERROR'];
  }
}

// review/status.log, but never through a link that stands in for review/.
function reviewStamp(dir: string): string {
  const review = path.join(dir, 'review');
  try {
    if (!fs.lstatSync(review).isDirectory()) return 'not a folder';
  } catch (error) {
    return failed(error);
  }
  return stampOf(path.join(review, 'status.log'));
}

function markerStamp(projectPath: string, sid: string): string {
  if (!ID_PATTERN.test(sid)) return '';
  const { dir } = checkedFolder(projectPath, 'stories', sid);
  return dir === null ? '' : stampOf(path.join(dir, 'phase.md'));
}

// Empty when the Feature has no file behind its detail.
function featureStamp(projectPath: string, fid: string, sids: readonly string[]): string {
  const { dir } = checkedFolder(projectPath, 'features', fid);
  if (dir === null) return '';
  const parts = [
    ...[...DETAIL_FILES, ...listed(dir)].map((name) => [name, stampOf(path.join(dir, name))]),
    ['review/status.log', reviewStamp(dir)],
    ...sids.map((sid) => [sid, markerStamp(projectPath, sid)]),
  ];
  return parts.filter(([, stamp]) => stamp !== '').map((part) => part.join('=')).join('|');
}

export interface FeatureRef {
  readonly project: string;
  readonly fid: string;
}

interface Stamped extends FeatureRef {
  readonly stamp: string;
  readonly sids: readonly string[];
}

const refOf = (card: BoardCard): FeatureRef & { readonly sids: readonly string[] } =>
  ({ project: card.project, fid: card.fid, sids: card.stories.map((s) => s.sid) });

// The Features a change may have touched.
function touched(board: Board, target: Target, known: ReadonlyMap<string, Stamped>): readonly FeatureRef[] {
  const cards = locate(board).map((e) => e.card);
  if (target.kind === 'issue') return [];
  // A refresh names no file, and one stands for every project's.
  if (target.kind === 'project') return [...cards.map(refOf), ...known.values()];
  if (target.kind === 'story') {
    return cards.filter((c) => c.project === target.project && c.stories.some((s) => s.sid === target.sid)).map(refOf);
  }
  return [{ project: target.project, fid: target.fid }];
}

export function createStamps() {
  let known: ReadonlyMap<string, Stamped> = new Map();
  // Projects whose Features have been stamped once: a project new to the board has changed nothing yet.
  let seen: ReadonlySet<string> = new Set();

  const stampAll = (board: Board, refs: readonly FeatureRef[]): readonly Stamped[] => {
    const paths = new Map(board.projects.map((p) => [p.id, p.path]));
    const cards = new Map(locate(board).map((e) => [cardKey(e.card), e.card]));
    const unique = new Map(refs.map((ref) => [cardKey(ref), ref]));
    return [...unique].flatMap(([key, { project, fid }]) => {
      const projectPath = paths.get(project);
      if (projectPath === undefined) return [];
      const card = cards.get(key);
      const sids = card === undefined ? (known.get(key)?.sids ?? []) : refOf(card).sids;
      return [{ project, fid, sids, stamp: featureStamp(projectPath, fid, sids) }];
    });
  };
  const keep = (entries: readonly Stamped[]): void => {
    known = new Map([...known, ...entries.map((e): [string, Stamped] => [cardKey(e), e])]);
  };

  return {
    // The first client seeds the stamps; a later one only adds the Features they lack.
    join(board: Board, first: boolean): void {
      if (first) known = new Map();
      const refs = locate(board).map((e) => refOf(e.card)).filter((ref) => !known.has(cardKey(ref)));
      keep(stampAll(board, refs));
      seen = new Set([...(first ? [] : seen), ...board.projects.map((p) => p.id)]);
    },
    // The Features whose files differ from when they were last stamped.
    changed(board: Board, target: Target): readonly FeatureRef[] {
      const present = new Set(board.projects.map((p) => p.id));
      known = new Map([...known].filter(([, entry]) => present.has(entry.project)));
      const fresh = board.projects.filter((p) => !seen.has(p.id)).map((p) => p.id);
      const unseen = locate(board).map((e) => e.card).filter((c) => fresh.includes(c.project)).map(refOf);
      keep(stampAll(board, unseen));
      seen = present;
      const entries = stampAll(board, touched(board, target, known));
      const changed = entries.filter((e) => e.stamp !== (known.get(cardKey(e))?.stamp ?? ''));
      keep(entries);
      return changed.map(({ project, fid }) => ({ project, fid }));
    },
  };
}
