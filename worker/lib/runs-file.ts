// <home>/runs.json: one entry per run a worker owns. Only the workers on this home write it.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN, stripBom } from './common.js';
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
  readonly state: 'running' | 'ended';
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A lock this old was left by a worker that died holding it: a write takes milliseconds.
const LOCK_STALE_MS = 5000;
const LOCK_GIVE_UP_MS = 15000;
const LOCK_POLL_MS = 10;
const LOCK_HELD: ReadonlySet<string> = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES']);
const sleeper = new Int32Array(new SharedArrayBuffer(4));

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
    (entry.ownerStart === undefined || typeof entry.ownerStart === 'string')
  );
}

// A missing file holds no runs; an unreadable or malformed one is warned about and holds none.
export function readRuns(home: string): readonly RunEntry[] {
  const file = path.join(home, 'runs.json');
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8'))) as { runs?: unknown } | null;
    return Array.isArray(parsed?.runs) ? parsed.runs.filter(isEntry) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`runs: ${file} cannot be read: ${(error as Error).message}`);
    return [];
  }
}

function isStale(file: string): boolean {
  try {
    return Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS;
  } catch {
    // Released in the meantime.
    return false;
  }
}

// Removes the lock folder if it is empty. A new holder's folder never is, so it is never removed.
function removeEmpty(lock: string): void {
  try {
    fs.rmdirSync(lock);
  } catch {
    // Held again, or already gone.
  }
}

// Removes only the stale files it saw, each named after one holder, so a newer holder's lock is left alone.
function clearStale(lock: string): void {
  try {
    for (const holder of fs.readdirSync(lock)) {
      const file = path.join(lock, holder);
      if (isStale(file)) fs.rmSync(file, { force: true });
    }
  } catch {
    // Released in the meantime.
    return;
  }
  removeEmpty(lock);
}

// The lock is a folder holding one file named after its holder. It is renamed into place with that file in it, which
// fails while another holder's is there. Returns the holder's name.
function acquire(lock: string): string {
  const holder = randomUUID();
  const staged = `${lock}.${holder}`;
  const until = Date.now() + LOCK_GIVE_UP_MS;
  fs.mkdirSync(staged);
  try {
    fs.writeFileSync(path.join(staged, holder), '');
    for (;;) {
      try {
        // The age of a lock counts from when it was taken, not from when the wait for it began.
        const now = new Date();
        fs.utimesSync(path.join(staged, holder), now, now);
        fs.renameSync(staged, lock);
        return holder;
      } catch (error) {
        // Windows answers EPERM or EACCES for a folder that is there.
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (!LOCK_HELD.has(code) || Date.now() >= until) throw error;
        clearStale(lock);
        Atomics.wait(sleeper, 0, 0, LOCK_POLL_MS);
      }
    }
  } finally {
    // Nothing is left here once it was renamed.
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

// Workers on one home take turns to rewrite the file, so that none loses another's entry.
function withLock<T>(home: string, work: () => T): T {
  const lock = path.join(home, 'runs.json.lock');
  fs.mkdirSync(home, { recursive: true });
  const holder = acquire(lock);
  try {
    return work();
  } finally {
    fs.rmSync(path.join(lock, holder), { force: true });
    removeEmpty(lock);
  }
}

const entryOf = (home: string, of: RunEntry): RunEntry | undefined =>
  readRuns(home).find((r) => runKey(r.project, r.fid) === runKey(of.project, of.fid));

function replace(home: string, entry: RunEntry): void {
  const others = readRuns(home).filter((r) => runKey(r.project, r.fid) !== runKey(entry.project, entry.fid));
  writeFileAtomic(path.join(home, 'runs.json'), JSON.stringify({ runs: [...others, entry] }, null, 2));
}

// Saves `entry` in place of the Feature's earlier one.
export function saveRun(home: string, entry: RunEntry): void {
  withLock(home, () => replace(home, entry));
}

// Saves `entry` only if the Feature's saved entry is still `seen`; says whether it did.
export function saveRunIfUnchanged(home: string, entry: RunEntry, seen: RunEntry | undefined): boolean {
  return withLock(home, () => {
    const current = entryOf(home, entry);
    const same = current?.run === seen?.run && current?.pid === seen?.pid && current?.state === seen?.state;
    if (same) replace(home, entry);
    return same;
  });
}

// Saves `entry` as ended, unless another run of the Feature has been saved since it was read.
export function markEnded(home: string, entry: RunEntry): void {
  withLock(home, () => {
    const current = entryOf(home, entry);
    if (current?.run === entry.run && current.pid === entry.pid) replace(home, { ...current, state: 'ended' });
  });
}
