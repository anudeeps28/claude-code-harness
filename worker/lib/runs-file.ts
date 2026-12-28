// <home>/runs.json: one entry per run a worker owns. Only the workers on this home write it. A file that cannot be read
// or understood is never written over; an entry this version does not understand is kept as it is.
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN, stripBom } from './common.js';
import { HttpError } from './http-json.js';
import { withLock } from './lock.js';
import { writeFileAtomic } from './settings.js';

// What runs.json saves about a run a control has touched. `pausing` and `parking` while its processes are still there.
const SAVED_CONTROLS = ['pausing', 'parking', 'paused', 'parked'] as const;
export type SavedControl = (typeof SAVED_CONTROLS)[number];

export interface RunEntry {
  readonly project: string;
  readonly fid: string;
  // The session id the program was started with.
  readonly run: string;
  readonly pid: number;
  // A moment, in ms, by which that program had started.
  readonly startedBy?: number;
  // Which start of the computer that was in, where the system names it (`bootId` in lib/spawn.ts).
  readonly boot?: string;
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
  // This ended build's slot was freed by what git and the code platform proved: it stays free.
  readonly freed?: boolean | undefined;
  // This ended run stopped at a question or a stuck story, so it is to be carried on once the person has dealt with it.
  readonly asks?: boolean | undefined;
  // This planning run approved its own plan, which was taken back.
  readonly unapproved?: boolean | undefined;
  // Why this ended run could not be carried on after an answer.
  readonly why?: string | undefined;
  readonly state: 'running' | 'ended';
  // What Pause, Stop now, Park, or a stop or crash of the worker made of the run.
  readonly control?: SavedControl | undefined;
  // What a pausing run was finishing when the button was pressed.
  readonly finishing?: string | undefined;
  // Why a process of a pausing run is still there.
  readonly left?: string | undefined;
  // Windows: programs that were there when the run was ended and could not be proven to be part of it, each as
  // "<name> (process <id>)", never with a command line.
  readonly leftOn?: readonly string[] | undefined;
  // The git lock files that stood when the run was ended.
  readonly locks?: readonly string[] | undefined;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const runKey = (project: string, fid: string): string => `${project}/${fid}`;

// The saved entry of a Feature, if there is one.
export const entryOf = (runs: readonly RunEntry[], of: Pick<RunEntry, 'project' | 'fid'>): RunEntry | undefined =>
  runs.find((r) => runKey(r.project, r.fid) === runKey(of.project, of.fid));

const areTexts = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((one) => typeof one === 'string'));

// A process is ended on the strength of `run` and `pid`, so an entry without both in full is not understood: it is kept
// as it is, holds a slot, and nothing is ended for it.
function isEntry(value: unknown): value is RunEntry {
  const entry = value as Partial<RunEntry> | null;
  return (
    typeof entry?.project === 'string' && ID_PATTERN.test(entry.project) &&
    typeof entry.fid === 'string' && ID_PATTERN.test(entry.fid) &&
    typeof entry.run === 'string' && SESSION_ID.test(entry.run) &&
    typeof entry.pid === 'number' && Number.isInteger(entry.pid) && entry.pid > 1 &&
    (entry.startedBy === undefined || typeof entry.startedBy === 'number') &&
    (entry.boot === undefined || typeof entry.boot === 'string') &&
    (entry.owner === undefined || Number.isInteger(entry.owner)) &&
    (entry.ownerStart === undefined || typeof entry.ownerStart === 'string') &&
    (entry.queued === undefined || typeof entry.queued === 'string') &&
    (entry.claimBefore === undefined || typeof entry.claimBefore === 'string') &&
    (entry.ownClaim === undefined || typeof entry.ownClaim === 'boolean') &&
    (entry.kind === undefined || entry.kind === 'plan') &&
    (entry.asked === undefined || (typeof entry.asked === 'object' && entry.asked !== null)) &&
    (entry.reached === undefined || typeof entry.reached === 'boolean') &&
    (entry.freed === undefined || typeof entry.freed === 'boolean') &&
    (entry.asks === undefined || typeof entry.asks === 'boolean') &&
    (entry.unapproved === undefined || typeof entry.unapproved === 'boolean') &&
    (entry.why === undefined || typeof entry.why === 'string') &&
    (entry.control === undefined || SAVED_CONTROLS.includes(entry.control)) &&
    (entry.finishing === undefined || typeof entry.finishing === 'string') &&
    (entry.left === undefined || typeof entry.left === 'string') &&
    areTexts(entry.leftOn) &&
    areTexts(entry.locks)
  );
}

const fileOf = (home: string): string => path.join(home, 'runs.json');

// An entry this version does not understand: its Feature, when it names one, and whether its run may still be on.
export interface Unknown {
  readonly project: string;
  readonly fid: string;
  readonly ended: boolean;
  // As it stands in the file.
  readonly entry: unknown;
}

export interface SavedRuns {
  readonly runs: readonly RunEntry[];
  readonly unknown: readonly Unknown[];
  // Why the file could not be read or understood.
  readonly problem?: string;
}

function unknownOf(entry: unknown, index: number): Unknown {
  const { project, fid, state } = (entry ?? {}) as Readonly<Record<string, unknown>>;
  const named = typeof project === 'string' && typeof fid === 'string';
  // One that names no Feature still counts, under a key no Feature has.
  return { project: named ? project : '', fid: named ? fid : String(index), ended: state === 'ended', entry };
}

const unusable = (why: string): SavedRuns => {
  const problem = `runs.json in the worker home ${why}; it was left as it is, and nothing is started or saved until it is put right; stop the worker before you delete it`;
  return { runs: [], unknown: [], problem };
};

// A missing file is simply empty.
export function readSavedRuns(home: string): SavedRuns {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(fileOf(home), 'utf8'))) as { runs?: unknown } | null;
    if (!Array.isArray(parsed?.runs)) return unusable('must hold {"runs": [...]}');
    const entries: readonly unknown[] = parsed.runs;
    return { runs: entries.filter(isEntry), unknown: entries.flatMap((e, i) => (isEntry(e) ? [] : [unknownOf(e, i)])) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { runs: [], unknown: [] };
    return unusable(`cannot be read (${code ?? 'not valid JSON'})`);
  }
}

// The runs this version understands; none while the file cannot be used.
export const readRuns = (home: string): readonly RunEntry[] => readSavedRuns(home).runs;

export const unknownKeys = (saved: SavedRuns): readonly string[] => saved.unknown.map((u) => runKey(u.project, u.fid));

// For the board: one warning for each entry this version does not understand.
export const unknownWarnings = (saved: SavedRuns): readonly string[] =>
  saved.unknown.map(({ project, fid }) => {
    const entry = 'runs.json in the worker home holds an entry';
    const what = 'that this version of the worker does not understand; it holds a slot';
    return project === '' ? `${entry} that names no Feature and ${what}` : `${project}/${fid}: ${entry} for it ${what}`;
  });

// The file as it may be written over; an HttpError while it cannot be used.
export function usableRuns(home: string): SavedRuns {
  const saved = readSavedRuns(home);
  if (saved.problem !== undefined) throw new HttpError(500, saved.problem);
  return saved;
}

function refuseIfUnknown(saved: SavedRuns, project: string, fid: string): void {
  if (unknownKeys(saved).includes(runKey(project, fid))) {
    throw new HttpError(409, `a run is already on: runs.json in the worker home holds a run of ${fid} that this version of the worker does not understand`);
  }
}

// Throws when nothing of the Feature may be started: the file cannot be used, or its entry is not understood.
export function refuseUnknownRun(home: string, project: string, fid: string): void {
  refuseIfUnknown(usableRuns(home), project, fid);
}

function replace(home: string, entry: RunEntry): void {
  const { runs, unknown } = usableRuns(home);
  const others = runs.filter((r) => runKey(r.project, r.fid) !== runKey(entry.project, entry.fid));
  writeFileAtomic(fileOf(home), JSON.stringify({ runs: [...unknown.map((u) => u.entry), ...others, entry] }, null, 2));
}

// Runs `work` while no run can be saved, by this worker or another on the same home.
export function underRunsLock<T>(home: string, work: () => T): T {
  return withLock(fileOf(home), work);
}

// Calls `start` and saves the entry it gives, only if the saved entry of the Feature `of` is still `seen` and `allowed`
// agrees to the saved runs; else `start` is not called and the answer is null. All in one hold of the lock, so two
// workers cannot both start a program for the last slot. `start` must not take this lock.
export function startRunIfUnchanged(
  home: string,
  of: Pick<RunEntry, 'project' | 'fid'>,
  seen: RunEntry | undefined,
  allowed: (saved: SavedRuns) => boolean = () => true,
  start: () => RunEntry,
): RunEntry | null {
  return underRunsLock(home, () => {
    const saved = usableRuns(home);
    refuseIfUnknown(saved, of.project, of.fid);
    const current = entryOf(saved.runs, of);
    const same = current?.run === seen?.run && current?.pid === seen?.pid && current?.state === seen?.state;
    if (!same || !allowed(saved)) return null;
    const entry = start();
    replace(home, entry);
    return entry;
  });
}

// Changes the saved entry of the run `of`, unless another run of the Feature has been saved since it was read. A
// field given as undefined is removed.
export function updateRun(home: string, of: RunEntry, changes: Partial<RunEntry>): void {
  underRunsLock(home, () => {
    const current = entryOf(usableRuns(home).runs, of);
    if (current?.run === of.run && current.pid === of.pid) replace(home, { ...current, ...changes });
  });
}
