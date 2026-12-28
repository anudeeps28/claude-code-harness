// tasks/features/<fid>/steps.jsonl: appended to only where git ignores it and never through a link, and read in pages.
import fs from 'node:fs';
import path from 'node:path';
import { OWNER_FILE } from './common.js';
import { checkedFolder } from './feature-file.js';
import { gitIgnores } from './plan-versions.js';
import type { StepDraft, StepRecord } from './step-record.js';

export interface StepPage {
  readonly steps: readonly unknown[];
  readonly next: number | null;
  readonly total: number;
}

const NAME = 'steps.jsonl';
const CHUNK = 64 * 1024;
const NEWLINE = 0x0a;
const NOFOLLOW = fs.constants.O_NOFOLLOW as number | undefined;
const SAFE_FLAGS = (NOFOLLOW ?? 0) | ((fs.constants.O_NONBLOCK as number | undefined) ?? 0);
const APPEND_FLAGS = fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | SAFE_FLAGS;
const READ_FLAGS = fs.constants.O_RDONLY | SAFE_FLAGS;

// Why each Feature's file was last not written or read, for the board; by project folder, then Feature.
const problems = new Map<string, ReadonlyMap<string, string>>();

function note(projectDir: string, fid: string, problem: string | null): void {
  const others = [...(problems.get(projectDir) ?? [])].filter(([other]) => other !== fid);
  problems.set(projectDir, new Map(problem === null ? others : [...others, [fid, problem]]));
}

export function stepWarnings(projectDir: string, projectId: string): readonly string[] {
  return [...(problems.get(projectDir) ?? [])].map(([fid, problem]) => `${projectId}: tasks/features/${fid}/${NAME} ${problem}`);
}

// An open handle on the Feature's file; null when there is none, or it is a link or not a file.
function open(projectDir: string, fid: string, flags: number): number | null {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return null;
  const file = path.join(folder.dir, NAME);
  let fd: number | null = null;
  try {
    // Windows has no O_NOFOLLOW: a link is looked for first.
    if (NOFOLLOW === undefined && fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
      throw Object.assign(new Error('a link'), { code: 'ELOOP' });
    }
    // The mode is used only when the file is made.
    fd = fs.openSync(file, flags, OWNER_FILE);
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error('not a file'), { code: 'not a file' });
    return fd;
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    const code = (error as NodeJS.ErrnoException).code ?? 'ERROR';
    if (code !== 'ENOENT') note(projectDir, fid, code === 'ELOOP' ? 'is a symbolic link and was not used' : `cannot be used (${code})`);
    return null;
  }
}

// A line's record; null for a line a crash left half written.
export function recordOf(line: string): StepRecord | null {
  try {
    const record = JSON.parse(line) as StepRecord | null;
    return Number.isInteger(record?.n) ? record : null;
  } catch {
    return null;
  }
}

interface Tail {
  // The number of the last whole record, 0 when there is none.
  readonly last: number;
  // The file ends in the middle of a line.
  readonly broken: boolean;
}

// Reads from the end, further back each time, until a whole record is found.
function tailOf(fd: number): Tail {
  const size = fs.fstatSync(fd).size;
  for (let length = Math.min(size, CHUNK); ; length = Math.min(size, length * 2)) {
    const bytes = Buffer.alloc(length);
    fs.readSync(fd, bytes, 0, length, size - length);
    const broken = length > 0 && bytes[length - 1] !== NEWLINE;
    // What follows the last newline is not whole, and neither is what comes before the first unless the read is all.
    const lines = bytes.toString('utf8').split('\n').slice(length < size ? 1 : 0, -1);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const record = recordOf(lines[i] as string);
      if (record !== null) return { last: record.n, broken };
    }
    if (length === size) return { last: 0, broken };
  }
}

// Saves the draft under the next number; null when it may not be saved, with the reason kept for the board.
export async function appendStep(projectDir: string, fid: string, draft: StepDraft): Promise<StepRecord | null> {
  const ignored = await gitIgnores(projectDir, ['tasks', 'features', fid, NAME].join('/'));
  if (ignored !== 'ignored') {
    const why = ignored === 'tracked' ? 'would be tracked by git: add tasks/features/ to .gitignore' : 'was not written: the project is not a git repository';
    note(projectDir, fid, why);
    return null;
  }
  const fd = open(projectDir, fid, APPEND_FLAGS);
  if (fd === null) return null;
  try {
    const tail = tailOf(fd);
    const record: StepRecord = { v: 1, n: tail.last + 1, ...draft };
    fs.writeFileSync(fd, `${tail.broken ? '\n' : ''}${JSON.stringify(record)}\n`);
    note(projectDir, fid, null);
    return record;
  } finally {
    fs.closeSync(fd);
  }
}

// Calls `onLine` for each whole line from the byte `from` on, with where the line ends, until it answers false; returns
// where the last one given to it ends. Split on newlines only: a record's text may hold other line separators.
export function eachLine(fd: number, from: number, onLine: (line: string, end: number) => unknown): number {
  const chunk = Buffer.alloc(CHUNK);
  let held: Buffer[] = [];
  let at = from;
  let end = from;
  for (let read = fs.readSync(fd, chunk, 0, CHUNK, at); read > 0; read = fs.readSync(fd, chunk, 0, CHUNK, at)) {
    let start = 0;
    for (let stop = chunk.indexOf(NEWLINE); stop !== -1 && stop < read; stop = chunk.indexOf(NEWLINE, start)) {
      const line = Buffer.concat([...held, chunk.subarray(start, stop)]).toString('utf8');
      held = [];
      start = stop + 1;
      end = at + start;
      if (onLine(line, end) === false) return end;
    }
    // Copied: the chunk is read into again.
    if (start < read) held.push(Buffer.from(chunk.subarray(start, read)));
    at += read;
  }
  return end;
}

// An open handle for reading the Feature's steps, to be closed by the caller; null when there is none to read.
export const openSteps = (projectDir: string, fid: string): number | null => open(projectDir, fid, READ_FLAGS);

// Where a line of the file ends, with what shows later that the file was only appended to since.
export interface Place {
  readonly offset: number;
  readonly ino: number;
  // The bytes just before it.
  readonly tail: Buffer;
}

const TAIL = 256;

function bytesBefore(fd: number, offset: number): Buffer {
  const bytes = Buffer.alloc(Math.min(offset, TAIL));
  fs.readSync(fd, bytes, 0, bytes.length, offset - bytes.length);
  return bytes;
}

export const placeAt = (fd: number, offset: number): Place => ({ offset, ino: fs.fstatSync(fd).ino, tail: bytesBefore(fd, offset) });

// False for a file that shrank, was replaced or was written over: it is read from its start.
export function stillAt(fd: number, place: Place): boolean {
  const { size, ino } = fs.fstatSync(fd);
  return ino === place.ino && size >= place.offset && bytesBefore(fd, place.offset).equals(place.tail);
}

interface Paged {
  // How far the records are counted, and how many there are to there.
  readonly counted: Place & { readonly total: number };
  // Where the last page given out ended: the place of the record numbered `after`.
  readonly page?: Place & { readonly after: number };
}

let paged: ReadonlyMap<string, Paged> = new Map();

function countOn(fd: number, held: Paged | undefined): Paged['counted'] {
  const from = held !== undefined && stillAt(fd, held.counted) ? held.counted : undefined;
  let total = from?.total ?? 0;
  const offset = eachLine(fd, from?.offset ?? 0, (line) => void (total += recordOf(line) === null ? 0 : 1));
  return { ...placeAt(fd, offset), total };
}

// The records numbered above `after`, at most `limit`. The file is read a chunk at a time, from where the page that
// ended at `after` did, when that is the one given out last; only the page is kept.
export function readSteps(projectDir: string, fid: string, after: number, limit: number): StepPage {
  const fd = openSteps(projectDir, fid);
  if (fd === null) return { steps: [], next: null, total: 0 };
  const key = path.join(projectDir, fid);
  const steps: StepRecord[] = [];
  let more = false;
  try {
    const held = paged.get(key);
    const counted = countOn(fd, held);
    const last = held?.page?.after === after && stillAt(fd, held.page) ? held.page : undefined;
    let ended = last?.offset ?? 0;
    eachLine(fd, ended, (line, end) => {
      const record = recordOf(line);
      if (record === null || record.n <= after) return true;
      more = steps.length === limit;
      if (more) return false;
      steps.push(record);
      ended = end;
      return true;
    });
    const newest = steps[steps.length - 1];
    const page = newest === undefined ? last : { ...placeAt(fd, ended), after: newest.n };
    paged = new Map(paged).set(key, { counted, ...(page === undefined ? {} : { page }) });
    return { steps, next: more && newest !== undefined ? newest.n : null, total: counted.total };
  } finally {
    fs.closeSync(fd);
  }
}
