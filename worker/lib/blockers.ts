// What a Feature waits for: each id of the blocked_by line of its task file. A blocker with a PR is finished when that PR
// is merged; one without, when its own task file is closed. Anything that cannot be told keeps the Feature waiting.
import path from 'node:path';
import { loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { startsAfter } from './board-line.js';
import type { WaitsOn } from './board-types.js';
import { ID_PATTERN } from './common.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { askMerged, isLookupBranch, peekMerged } from './merged-prs.js';
import type { Answer } from './merged-prs.js';
import type { Project } from './projects.js';
import { lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';

interface Blocker {
  readonly name: string;
  // Set when the PR of this branch decides.
  readonly branch?: string;
  // Finished, when no PR decides.
  readonly done: boolean;
  readonly note?: string;
}

// Why a Feature with no task file is not started, or null: without the file nobody knows what it waits for.
export const unstartable = (fid: string, items: readonly TrackerItem[]): string | null =>
  items.some((i) => i.id === fid) ? null : `Not started: it has no task file tasks/issues/${fid}.md`;

// The files that say whether a blocker has a PR: why one that is there cannot be read, or null.
function unreadable(project: Project, id: string): string | null {
  const folder = checkedFolder(project.path, 'features', id);
  if (folder.dir === null) return folder.warning ?? null;
  for (const file of ['feature-state.md', 'progress.log']) {
    const { warning } = readFeatureText(path.join(folder.dir, file), `tasks/features/${id}/${file}`);
    if (warning !== undefined) return warning;
  }
  return null;
}

const hasPr = (facts: FeatureFacts): boolean => facts.log.some((l) => l.event === 'pr-opened');

function noPr(id: string, name: string, facts: FeatureFacts | null, item: TrackerItem | undefined): Blocker {
  if (item?.state === 'closed') return { name, done: true };
  const hopeless = item === undefined && (facts === null || lastRunEvent(facts.log) === 'run-finished');
  return { name, done: false, ...(hopeless ? { note: `it has no task file tasks/issues/${id}.md to close` } : {}) };
}

function blockerOf(project: Project, id: string, items: readonly TrackerItem[]): Blocker {
  if (!ID_PATTERN.test(id)) return { name: id, done: false, note: 'blocked_by names something that is not an id' };
  const facts = loadFeature(project.path, project.id, id).value;
  const item = items.find((i) => i.id === id);
  const found = facts?.hasState === true ? facts : null;
  const name = found?.state.header['title'] || item?.title || id;
  // A closed task says nothing while a file that may name its PR cannot be read.
  const problem = unreadable(project, id);
  if (problem !== null) return { name, done: false, note: problem };
  if (facts === null || !hasPr(facts)) return noPr(id, name, found, item);
  const branch = facts.state.header['feature-branch'] ?? '';
  if (!isLookupBranch(branch)) return { name, done: false, note: 'its feature-state.md names no usable branch' };
  return { name, done: false, branch };
}

const waits = (blocker: Blocker, note = blocker.note): string =>
  `${startsAfter(blocker.name)}${note === undefined ? '' : ` · ${note}`}`;

type Named = Blocker & { readonly id: string };

const blockersOf = (project: Project, fid: string, items: readonly TrackerItem[]): readonly Named[] =>
  (items.find((i) => i.id === fid)?.blockedBy ?? []).map((id) => ({ ...blockerOf(project, id, items), id }));

const stillHolds = (blocker: Blocker, answer: Answer | undefined): string | null =>
  answer?.state === 'merged' ? null : waits(blocker, answer?.why);

export interface Held {
  readonly why: string;
  readonly on: WaitsOn;
}

// What the Feature waits for and why, or null; it never waits for a lookup. For the board.
export function heldBy(project: Project, fid: string, items: readonly TrackerItem[]): Held | null {
  for (const blocker of blockersOf(project, fid, items)) {
    if (blocker.done) continue;
    const why = blocker.branch === undefined ? waits(blocker) : stillHolds(blocker, peekMerged(project, blocker.branch));
    if (why !== null) return { why, on: { project: project.id, fid: blocker.id, title: blocker.name } };
  }
  return null;
}

export const waitingNow = (project: Project, fid: string, items: readonly TrackerItem[]): string | null =>
  heldBy(project, fid, items)?.why ?? null;

// The same, after every lookup it needs has answered. For the start.
export async function waitingFor(project: Project, fid: string, items: readonly TrackerItem[]): Promise<string | null> {
  for (const blocker of blockersOf(project, fid, items)) {
    if (blocker.done) continue;
    const why = blocker.branch === undefined ? waits(blocker) : stillHolds(blocker, await askMerged(project, blocker.branch));
    if (why !== null) return why;
  }
  return null;
}
