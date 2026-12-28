// <home>/queue.json: the Features that wait in Up next, in order. A file that cannot be understood is never rewritten.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN, stripBom } from './common.js';
import { HttpError } from './http-json.js';
import { withLock } from './lock.js';
import { runKey } from './runs-file.js';
import { writeFileAtomic } from './settings.js';

export interface QueueKey {
  readonly project: string;
  readonly fid: string;
}

export interface QueueEntry extends QueueKey {
  // A planning request; absent for a build.
  readonly kind?: 'plan' | undefined;
  // Names this stay in the list, so that a run started from it is recognised after a crash.
  readonly id?: string;
  // The process id of the worker that added it, and when (ms): it has the first go at starting it.
  readonly by?: number;
  readonly at?: number;
  // Stays in the list without a number and is never started.
  readonly parked?: boolean;
  // A parked build that the person resumed.
  readonly resume?: boolean;
  // Was finished, or had its PR open, already when it was added: the person asked for it all the same.
  readonly over?: boolean;
  // Added by the approval of its plan, not by a start.
  readonly approval?: boolean;
}

export interface QueueRead {
  readonly items: readonly QueueEntry[];
  // Why the file could not be understood.
  readonly problem?: string;
}

const fileOf = (home: string): string => path.join(home, 'queue.json');

export function isQueueKey(value: unknown): value is QueueKey {
  const entry = value as Partial<QueueKey> | null;
  return typeof entry?.project === 'string' && ID_PATTERN.test(entry.project) && typeof entry.fid === 'string' && ID_PATTERN.test(entry.fid);
}

export function readQueue(home: string): QueueRead {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(fileOf(home), 'utf8'))) as { items?: unknown } | null;
    if (!Array.isArray(parsed?.items) || !parsed.items.every(isQueueKey)) {
      return { items: [], problem: 'queue.json in the worker home must hold {"items":[{"project","fid"}]}; it was left as it is' };
    }
    return { items: parsed.items as readonly QueueEntry[] };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { items: [] };
    return { items: [], problem: `queue.json in the worker home cannot be read (${code ?? 'not valid JSON'}); it was left as it is` };
  }
}

// The number of each entry that is not parked, from 1.
export function positionsOf(items: readonly QueueEntry[]): ReadonlyMap<string, number> {
  return new Map(items.filter((e) => e.parked !== true).map((e, index) => [runKey(e.project, e.fid), index + 1]));
}

// Rewrites the list under its lock; `work` returns the list as it was to leave the file alone.
function change(home: string, work: (items: readonly QueueEntry[]) => readonly QueueEntry[]): readonly QueueEntry[] {
  return withLock(fileOf(home), () => {
    const { items, problem } = readQueue(home);
    if (problem !== undefined) throw new HttpError(409, problem);
    const next = work(items);
    if (next !== items) writeFileAtomic(fileOf(home), JSON.stringify({ items: next }, null, 2));
    return next;
  });
}

const keyOf = (entry: QueueKey): string => runKey(entry.project, entry.fid);

const newEntry = ({ project, fid, kind }: QueueEntry) => ({
  project, fid, id: randomUUID(), by: process.pid, at: Date.now(), ...(kind === 'plan' ? { kind } : {}),
});

function refuseListed(items: readonly QueueEntry[], key: QueueKey): void {
  if (items.some((e) => keyOf(e) === keyOf(key))) throw new HttpError(409, `${key.fid} is already in Up next`);
}

// Throws what adding the Feature would refuse with now; writes nothing.
export function checkAddable(home: string, key: QueueKey): void {
  const { items, problem } = readQueue(home);
  if (problem !== undefined) throw new HttpError(409, problem);
  refuseListed(items, key);
}

// Puts the Feature last and returns its number. `refusal` is asked under the lock, so that a Feature that has just left
// the list to be built is not added again.
export function addToQueue(home: string, added: QueueEntry, refusal: () => string | null): number {
  const items = change(home, (current) => {
    refuseListed(current, added);
    const why = refusal();
    if (why !== null) throw new HttpError(409, why);
    const over = added.over === true ? { over: true } : {};
    const approval = added.approval === true ? { approval: true } : {};
    return [...current, { ...newEntry(added), ...over, ...approval }];
  });
  return positionsOf(items).get(keyOf(added)) as number;
}

// Marks the Feature parked in the list; one that is not listed is added.
export function parkInQueue(home: string, key: QueueEntry): void {
  change(home, (current) => {
    if (current.some((e) => keyOf(e) === keyOf(key) && e.parked === true)) return current;
    return [...current.filter((e) => keyOf(e) !== keyOf(key)), { ...newEntry(key), parked: true }];
  });
}

// Puts a parked Feature last, as an entry that waits for its start.
export function unparkInQueue(home: string, key: QueueEntry, over: boolean): void {
  change(home, (current) => [
    ...current.filter((e) => keyOf(e) !== keyOf(key)),
    { ...newEntry(key), resume: true, ...(over ? { over: true } : {}) },
  ]);
}

export function removeFromQueue(home: string, entry: QueueEntry): void {
  change(home, (current) => {
    const left = current.filter((e) => keyOf(e) !== keyOf(entry) || e.id !== entry.id);
    return left.length === current.length ? current : left;
  });
}

export function dropFromQueue(home: string, project: string): void {
  change(home, (current) => (current.some((e) => e.project === project) ? current.filter((e) => e.project !== project) : current));
}

export function reorderQueue(home: string, wanted: readonly QueueKey[]): void {
  change(home, (current) => {
    const byKey = new Map(current.map((e) => [keyOf(e), e]));
    const keys = wanted.map(keyOf);
    const exact = keys.length === current.length && new Set(keys).size === keys.length && keys.every((k) => byKey.has(k));
    if (!exact) throw new HttpError(409, 'the new order must hold exactly the entries of Up next: read it again');
    return keys.map((k) => byKey.get(k) as QueueEntry);
  });
}
