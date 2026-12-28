// The app's own log, <HARNESS_HOME>/logs/app.log, and three older files. It writes at once and keeps no file
// open, so a crash loses nothing and Windows can rename the file. It never throws.
import fs from 'node:fs';
import path from 'node:path';
import { clean, errorText } from './log-filter.js';

export type LogFacts = Readonly<Record<string, string | number>>;

export interface LogOptions {
  // <HARNESS_HOME>/logs. It has no default.
  readonly folder: string;
  readonly version: string;
  // Milliseconds since 1970.
  readonly now: () => number;
}

export interface AppLog {
  readonly write: (event: string, facts?: LogFacts, error?: unknown) => void;
  // The log file, or null while it cannot be written.
  readonly place: () => string | null;
  // Notes a run before this one that has no app-closed. Called before this run writes app-started.
  readonly noteLastRun: () => void;
  // Takes away what others may do with this log's files and, with `foldersToo`, with the home and its logs folder:
  // only for the home of the harness, as one the person chose may be shared on purpose.
  readonly closeToOthers: (foldersToo: boolean) => void;
}

const WRITER = 'app';
const FILE_LIMIT = 1024 * 1024;
const OLDER_FILES = 3;
const ENTRY_LIMIT = 64 * 1024;
const SAME_AGAIN_MS = 10_000;
const CUT_NOTE = '\n  (cut: this entry was longer than 64 KB)\n';

const nameOf = (older: number) => (older === 0 ? `${WRITER}.log` : `${WRITER}.${older}.log`);

function sizeOf(file: string): number {
  const found = fs.statSync(file, { throwIfNoEntry: false });
  if (found && !found.isFile()) throw new Error(`${file} is not a file`);
  return found?.size ?? 0;
}

// The oldest file goes, and every other one becomes one older. When a file cannot be renamed, as one held
// open on Windows cannot, those already moved are moved back and nothing is deleted.
function rotate(folder: string): void {
  const gone = path.join(folder, `${WRITER}.old`);
  const moved: [string, string][] = [];
  const move = (from: string, to: string) => {
    if (!fs.existsSync(from)) return;
    fs.renameSync(from, to);
    moved.push([from, to]);
  };
  try {
    move(path.join(folder, nameOf(OLDER_FILES)), gone);
    for (let older = OLDER_FILES - 1; older >= 0; older -= 1) {
      move(path.join(folder, nameOf(older)), path.join(folder, nameOf(older + 1)));
    }
  } catch (error) {
    for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
    throw error;
  }
  try {
    fs.rmSync(gone, { force: true });
  } catch {
    // Held open: the next rotation replaces it.
  }
}

// As worker/lib/common.ts has them.
const OWNER_FOLDER = 0o700;
const OWNER_FILE = 0o600;

// Takes from one folder or file of ours what others may do with it, and says whether it is ours to go on into. One
// that is not there, is a link, is of another kind or has another owner is left as it is.
function ownerOnly(at: string, kind: 'folder' | 'file', own: number): boolean {
  const found = fs.lstatSync(at, { throwIfNoEntry: false });
  const isKind = (stats: fs.Stats) => (kind === 'folder' ? stats.isDirectory() : stats.isFile());
  if (!found || !isKind(found) || found.uid !== own) return false;
  const keep = kind === 'folder' ? OWNER_FOLDER : OWNER_FILE;
  if ((found.mode & 0o077) === 0) return true;
  // Opened without following a link, and looked at again, so that what is changed is what was looked at.
  const opened = fs.openSync(at, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stats = fs.fstatSync(opened);
    if (!isKind(stats) || stats.uid !== own) return false;
    fs.fchmodSync(opened, stats.mode & keep);
    return true;
  } finally {
    fs.closeSync(opened);
  }
}

const isFolder = (at: string): boolean => fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory() === true;

// A build from before this, or a person, may have made these open to others. Windows has no such modes.
function closeToOthers(folder: string, foldersToo: boolean): void {
  const own = process.getuid?.();
  if (own === undefined) return;
  // The home first; no file is reached through a link.
  const usable = (at: string) => (foldersToo ? ownerOnly(at, 'folder', own) : isFolder(at));
  if (![path.dirname(folder), folder].every(usable)) return;
  for (let older = 0; older <= OLDER_FILES; older += 1) ownerOnly(path.join(folder, nameOf(older)), 'file', own);
}

// The worker's access key, when the worker keeps one beside the logs.
function accessKey(folder: string): string[] {
  try {
    const file = path.join(folder, '..', 'token');
    return sizeOf(file) > ENTRY_LIMIT ? [] : [fs.readFileSync(file, 'utf8').trim()];
  } catch {
    // No key that can be read is no key to leave out; the patterns still apply.
    return [];
  }
}

function limited(entry: string): string {
  if (Buffer.byteLength(entry) <= ENTRY_LIMIT) return entry;
  // Room for the note, and for a character cut in half.
  const room = ENTRY_LIMIT - Buffer.byteLength(CUT_NOTE) - 4;
  return `${Buffer.from(entry).subarray(0, room).toString('utf8')}${CUT_NOTE}`;
}

interface Entry {
  readonly event: string;
  readonly facts: string;
  // Already cleaned.
  readonly error: string;
}

function entryOf(secrets: readonly string[], event: string, facts: LogFacts, error: unknown): Entry {
  const said = Object.entries(facts)
    .map(([name, value]) => ` ${name}=${clean(String(value), secrets).replace(/[\u0000-\u001f]+/g, ' ')}`);
  return { event, facts: said.join(''), error: error === undefined ? '' : clean(errorText(error), secrets) };
}

interface Seen { readonly event: string; readonly since: number; again: number }

// The same error again within 10 s is counted. The count is written once the 10 s are over, or at the end.
function repeats(append: (event: string, facts: string, at: number) => void) {
  const seen = new Map<string, Seen>();
  return {
    flush: (now: number, all: boolean) => {
      for (const [key, { event, since, again }] of seen) {
        if (!all && now - since < SAME_AGAIN_MS) continue;
        seen.delete(key);
        if (again > 0) append('repeated', ` of=${event} times=${again} first=${new Date(since).toISOString()}`, now);
      }
    },
    // True when this one was already written.
    counted: ({ event, facts, error }: Entry, now: number): boolean => {
      const key = `${event}\n${error || facts}`;
      const before = seen.get(key);
      if (before) before.again += 1;
      else seen.set(key, { event, since: now, again: 0 });
      return before !== undefined;
    },
  };
}

// The newest first; a file that is not there or cannot be read is as good as empty.
function textsOf(folder: string): string[] {
  return Array.from({ length: OLDER_FILES + 1 }, (_, older) => {
    try {
      const file = path.join(folder, nameOf(older));
      return sizeOf(file) > 0 ? fs.readFileSync(file, 'utf8') : '';
    } catch {
      return '';
    }
  });
}

// The time of the last line of a run that did not write app-closed, or undefined.
function unclosedRun(folder: string): string | undefined {
  let last: string | undefined;
  for (const text of textsOf(folder)) {
    const lines = [...text.matchAll(/^(\d{4}-\d\d-\d\dT[\d:.]+Z) app \S+ (\S+)/gm)];
    last ??= lines.at(-1)?.[1];
    const mark = lines.map((line) => line[2]).filter((event) => event === 'app-started' || event === 'app-closed').at(-1);
    if (mark !== undefined) return mark === 'app-closed' ? undefined : last;
  }
  // The start of that run was in a file that has been deleted since.
  return last;
}

export function createLog({ folder, version, now }: LogOptions): AppLog {
  const file = path.join(folder, nameOf(0));
  let written = false;
  let said = false;

  const append = (event: string, rest: string, at: number) => {
    const entry = limited(`${new Date(at).toISOString()} ${WRITER} ${version} ${event}${rest}\n`);
    try {
      fs.mkdirSync(folder, { recursive: true, mode: OWNER_FOLDER });
      const size = sizeOf(file);
      if (size > 0 && size + Buffer.byteLength(entry) > FILE_LIMIT) rotate(folder);
      fs.appendFileSync(file, entry, { mode: OWNER_FILE });
      written = true;
    } catch (error) {
      written = false;
      if (!said) console.log(`the log cannot be written: ${file}: ${(error as Error).message}`);
      said = true;
    }
  };
  const repeated = repeats(append);

  const write: AppLog['write'] = (event, facts = {}, error) => {
    try {
      const at = now();
      repeated.flush(at, event === 'app-closed');
      const entry = entryOf(accessKey(folder), event, facts, error);
      // Only errors are counted: every start, stop and crash has its own line.
      const again = (entry.error !== '' || event.endsWith('-error')) && repeated.counted(entry, at);
      if (again && event.endsWith('-error')) return;
      const below = again ? ' error=same-as-before' : entry.error && `\n${entry.error.replace(/^/gm, '  ')}`;
      append(event, `${entry.facts}${below}`, at);
    } catch (failure) {
      console.log(`the log could not take "${event}": ${String(failure)}`);
    }
  };

  return {
    write,
    place: () => (written && fs.existsSync(file) ? file : null),
    noteLastRun: () => {
      const last = unclosedRun(folder);
      if (last !== undefined) write('app-ended-badly', { 'last-line': last });
    },
    closeToOthers: (foldersToo) => {
      try {
        closeToOthers(folder, foldersToo);
      } catch (error) {
        write('home-left-open', {}, error);
      }
    },
  };
}
