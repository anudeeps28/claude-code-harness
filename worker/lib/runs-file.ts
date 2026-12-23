// <home>/runs.json: one entry per run a worker owns. Only the workers on this home write it.
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN, stripBom } from './common.js';
import { SAVED_CONTROLS } from './controls.js';
import type { SavedControl } from './controls.js';
import { withLock } from './lock.js';
import { writeFileAtomic } from './settings.js';

export interface RunEntry {
  readonly project: string;
  readonly fid: string;
  // The session id the program was started with.
  readonly run: string;
  readonly pid: number;
  // The process id of the worker that owns the run.
  readonly owner?: number;
  // When that worker started, as the system reports it.
  readonly ownerStart?: string;
  // The id of the Up next entry this run was started from, so that the entry is never started twice.
  readonly queued?: string;
  // The Feature's claim as it stood when the run was started.
  readonly claimBefore?: string;
  // That claim was one of an ended run of the worker's, which this run takes over.
  readonly ownClaim?: boolean;
  // A planning run; absent for a build.
  readonly kind?: 'plan' | undefined;
  // The typed answers there were when this planning run started, each as a hash, by question id.
  readonly asked?: Readonly<Record<string, string>> | undefined;
  // This planning run has ended at its plan gate, or its slot was given back there.
  readonly reached?: boolean | undefined;
  // Why this ended run could not be carried on after an answer.
  readonly why?: string | undefined;
  readonly state: 'running' | 'ended';
  // What Pause, Stop now, Park, or a stop or crash of the worker made of the run.
  readonly control?: SavedControl | undefined;
  // What a pausing run was finishing when the button was pressed.
  readonly finishing?: string | undefined;
  // Why a process of a pausing run is still there.
  readonly left?: string | undefined;
  // The git lock files that stood when the run was ended.
  readonly locks?: readonly string[] | undefined;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const runKey = (project: string, fid: string): string => `${project}/${fid}`;

// A process is ended on the strength of these two fields, so an entry without both in full is ignored.
function isEntry(value: unknown): value is RunEntry {
  const entry = value as Partial<RunEntry> | null;
  return (
    typeof entry?.project === 'string' && ID_PATTERN.test(entry.project) &&
    typeof entry.fid === 'string' && ID_PATTERN.test(entry.fid) &&
    typeof entry.run === 'string' && SESSION_ID.test(entry.run) &&
    typeof entry.pid === 'number' && Number.isInteger(entry.pid) && entry.pid > 1 &&
    (entry.owner === undefined || Number.isInteger(entry.owner)) &&
    (entry.ownerStart === undefined || typeof entry.ownerStart === 'string') &&
    (entry.queued === undefined || typeof entry.queued === 'string') &&
    (entry.claimBefore === undefined || typeof entry.claimBefore === 'string') &&
    (entry.ownClaim === undefined || typeof entry.ownClaim === 'boolean') &&
    (entry.kind === undefined || entry.kind === 'plan') &&
    (entry.asked === undefined || (typeof entry.asked === 'object' && entry.asked !== null)) &&
    (entry.reached === undefined || typeof entry.reached === 'boolean') &&
    (entry.why === undefined || typeof entry.why === 'string') &&
    (entry.control === undefined || SAVED_CONTROLS.includes(entry.control)) &&
    (entry.finishing === undefined || typeof entry.finishing === 'string') &&
    (entry.left === undefined || typeof entry.left === 'string') &&
    (entry.locks === undefined || (Array.isArray(entry.locks) && entry.locks.every((lock) => typeof lock === 'string')))
  );
}

const fileOf = (home: string): string => path.join(home, 'runs.json');

// A missing file holds no runs; an unreadable or malformed one is warned about and holds none.
export function readRuns(home: string): readonly RunEntry[] {
  const file = fileOf(home);
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8'))) as { runs?: unknown } | null;
    return Array.isArray(parsed?.runs) ? parsed.runs.filter(isEntry) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`runs: ${file} cannot be read: ${(error as Error).message}`);
    return [];
  }
}

const entryOf = (home: string, of: Pick<RunEntry, 'project' | 'fid'>): RunEntry | undefined =>
  readRuns(home).find((r) => runKey(r.project, r.fid) === runKey(of.project, of.fid));

function replace(home: string, entry: RunEntry): void {
  const others = readRuns(home).filter((r) => runKey(r.project, r.fid) !== runKey(entry.project, entry.fid));
  writeFileAtomic(fileOf(home), JSON.stringify({ runs: [...others, entry] }, null, 2));
}

// Saves `entry` in place of the Feature's earlier one.
export function saveRun(home: string, entry: RunEntry): void {
  withLock(fileOf(home), () => replace(home, entry));
}

// Calls `start` and saves the entry it gives, only if the saved entry of the Feature `of` is still `seen` and `allowed`
// agrees to the saved runs; else `start` is not called and the answer is null. All in one hold of the lock, so two
// workers cannot both start a program for the last slot. `start` must not take this lock.
export function startRunIfUnchanged(
  home: string,
  of: Pick<RunEntry, 'project' | 'fid'>,
  seen: RunEntry | undefined,
  allowed: (runs: readonly RunEntry[]) => boolean = () => true,
  start: () => RunEntry,
): RunEntry | null {
  return withLock(fileOf(home), () => {
    const current = entryOf(home, of);
    const same = current?.run === seen?.run && current?.pid === seen?.pid && current?.state === seen?.state;
    if (!same || !allowed(readRuns(home))) return null;
    const entry = start();
    replace(home, entry);
    return entry;
  });
}

// Changes the saved entry of the run `of`, unless another run of the Feature has been saved since it was read. A
// field given as undefined is removed.
export function updateRun(home: string, of: RunEntry, changes: Partial<RunEntry>): void {
  withLock(fileOf(home), () => {
    const current = entryOf(home, of);
    if (current?.run === of.run && current.pid === of.pid) replace(home, { ...current, ...changes });
  });
}
