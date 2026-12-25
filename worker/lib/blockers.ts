// What a Feature waits for: each id of the blocked_by line of its task file. A blocker is finished when it is merged
// (lib/proof.ts) or, with no PR and none of its stories on the base, when its own task file is closed. Anything that
// cannot be told keeps the Feature waiting.
import path from 'node:path';
import { loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { startsAfter } from './board-line.js';
import type { WaitsOn } from './board-types.js';
import { ID_PATTERN } from './common.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { notAsked } from './branch-prs.js';
import type { Project } from './projects.js';
import { isMerged, lastProof, proveFeature } from './proof.js';
import type { Proof } from './proof.js';
import { lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';

interface Blocker {
  readonly id: string;
  readonly name: string;
  // Why it keeps the Feature waiting, whatever else is true of it.
  readonly broken?: string;
  // Its files, when it has a feature-state.md, or only a log.
  readonly facts: FeatureFacts | null;
  readonly item: TrackerItem | undefined;
}

const NOT_ASKED = 'GitHub could not be asked';

// Why a Feature with no task file is not started, or null: without the file nobody knows what it waits for.
export const unstartable = (fid: string, items: readonly TrackerItem[]): string | null =>
  items.some((i) => i.id === fid) ? null : `Not started: it has no task file tasks/issues/${fid}.md`;

// The files that say what a blocker's work is and whether it has a PR: why one that is there cannot be read, or null.
function unreadable(project: Project, id: string): string | null {
  const folder = checkedFolder(project.path, 'features', id);
  if (folder.dir === null) return folder.warning ?? null;
  for (const file of ['feature-state.md', 'progress.log', 'plan.md']) {
    const { warning } = readFeatureText(path.join(folder.dir, file), `tasks/features/${id}/${file}`);
    if (warning !== undefined) return warning;
  }
  return null;
}

const hasPr = (facts: FeatureFacts): boolean => facts.log.some((l) => l.event === 'pr-opened');

function blockerOf(project: Project, id: string, items: readonly TrackerItem[]): Blocker {
  const item = items.find((i) => i.id === id);
  if (!ID_PATTERN.test(id)) return { id, name: id, broken: 'blocked_by names something that is not an id', facts: null, item };
  const facts = loadFeature(project.path, project.id, id).value;
  const name = (facts?.hasState === true ? facts.state.header['title'] : '') || item?.title || id;
  // A closed task says nothing while a file that may name its PR cannot be read.
  const problem = unreadable(project, id);
  return { id, name, facts, item, ...(problem === null ? {} : { broken: problem }) };
}

const waits = (blocker: Blocker, note?: string): string =>
  `${startsAfter(blocker.name)}${note === undefined ? '' : ` · ${note}`}`;

function hopeless({ id, facts, item }: Blocker): string | undefined {
  const none = item === undefined && (facts === null || facts.hasState === false || lastRunEvent(facts.log) === 'run-finished');
  return none ? `it has no task file tasks/issues/${id}.md to close` : undefined;
}

// With nothing proven: a PR in the log is waited for, and without one only a closed task counts.
function byFiles(blocker: Blocker): string | null {
  if (blocker.facts !== null && hasPr(blocker.facts)) return waits(blocker);
  return blocker.item?.state === 'closed' ? null : waits(blocker, hopeless(blocker));
}

function byProof(project: Project, blocker: Blocker, proof: Proof): string | null {
  // A lookup that failed is never taken for an answer.
  const failed = proof.branch !== null && notAsked(project, proof.branch);
  if (isMerged(proof)) return failed ? waits(blocker, NOT_ASKED) : null;
  const begun = proof.openPr !== null || proof.mergedPr || proof.byLog || proof.there.length > 0;
  if (failed) return waits(blocker, NOT_ASKED);
  if (!begun) return blocker.item?.state === 'closed' ? null : waits(blocker, hopeless(blocker));
  return waits(blocker, proof.byLog && proof.branch === null ? 'its feature-state.md names no usable branch' : undefined);
}

// Why the Feature waits for this one, or null.
function held(project: Project, blocker: Blocker, proof: Proof | undefined): string | null {
  if (blocker.broken !== undefined) return waits(blocker, blocker.broken);
  return proof === undefined ? byFiles(blocker) : byProof(project, blocker, proof);
}

const blockersOf = (project: Project, fid: string, items: readonly TrackerItem[]): readonly Blocker[] =>
  (items.find((i) => i.id === fid)?.blockedBy ?? []).map((id) => blockerOf(project, id, items));

export interface Held {
  readonly why: string;
  readonly on: WaitsOn;
}

// What the Feature waits for and why, or null; it never waits for git or a lookup. For the board.
export function heldBy(project: Project, fid: string, items: readonly TrackerItem[]): Held | null {
  for (const blocker of blockersOf(project, fid, items)) {
    const why = held(project, blocker, blocker.facts?.hasState === true ? lastProof(project, blocker.id) : undefined);
    if (why !== null) return { why, on: { project: project.id, fid: blocker.id, title: blocker.name } };
  }
  return null;
}

export const waitingNow = (project: Project, fid: string, items: readonly TrackerItem[]): string | null =>
  heldBy(project, fid, items)?.why ?? null;

// The same, after every lookup it needs has answered. For the start.
export async function waitingFor(project: Project, fid: string, items: readonly TrackerItem[]): Promise<string | null> {
  for (const blocker of blockersOf(project, fid, items)) {
    const provable = blocker.broken === undefined && blocker.facts?.hasState === true;
    const why = held(project, blocker, provable ? await proveFeature(project, blocker.facts as FeatureFacts) : undefined);
    if (why !== null) return why;
  }
  return null;
}
