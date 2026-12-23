// <home>/runs.json: one entry per run a worker owns. Only the workers on this home write it.
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN, stripBom } from './common.js';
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
  readonly state: 'running' | 'ended';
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
    (entry.claimBefore === undefined || typeof entry.claimBefore === 'string')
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

const entryOf = (home: string, of: RunEntry): RunEntry | undefined =>
  readRuns(home).find((r) => runKey(r.project, r.fid) === runKey(of.project, of.fid));

function replace(home: string, entry: RunEntry): void {
  const others = readRuns(home).filter((r) => runKey(r.project, r.fid) !== runKey(entry.project, entry.fid));
  writeFileAtomic(fileOf(home), JSON.stringify({ runs: [...others, entry] }, null, 2));
}

// Saves `entry` in place of the Feature's earlier one.
export function saveRun(home: string, entry: RunEntry): void {
  withLock(fileOf(home), () => replace(home, entry));
}

// Saves `entry` only if the Feature's saved entry is still `seen` and `allowed` agrees to the saved runs; says whether
// it did. Both are checked under the lock, so two workers cannot both take the last slot.
export function saveRunIfUnchanged(
  home: string,
  entry: RunEntry,
  seen: RunEntry | undefined,
  allowed: (runs: readonly RunEntry[]) => boolean = () => true,
): boolean {
  return withLock(fileOf(home), () => {
    const current = entryOf(home, entry);
    const same = current?.run === seen?.run && current?.pid === seen?.pid && current?.state === seen?.state;
    if (!same || !allowed(readRuns(home))) return false;
    replace(home, entry);
    return true;
  });
}

// Saves `entry` as ended, unless another run of the Feature has been saved since it was read.
export function markEnded(home: string, entry: RunEntry): void {
  withLock(fileOf(home), () => {
    const current = entryOf(home, entry);
    if (current?.run === entry.run && current.pid === entry.pid) replace(home, { ...current, state: 'ended' });
  });
}
