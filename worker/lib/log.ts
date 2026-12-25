// The worker's own log, <HARNESS_HOME>/logs/worker.log, and three older files. It writes at once and keeps no
// file open, so a crash loses nothing and Windows can rename the file. It never throws. The desktop app keeps
// its own log in the same line form; neither module may import the other.
import fs from 'node:fs';
import path from 'node:path';
import { OWNER_FILE, OWNER_FOLDER } from './common.js';
import { clean, errorText } from './log-filter.js';

export type LogFacts = Readonly<Record<string, string | number>>;

export interface LogOptions {
  // <HARNESS_HOME>/logs. It has no default.
  readonly folder: string;
  readonly version: string;
  // Milliseconds since 1970.
  readonly now: () => number;
}

export interface WorkerLog {
  readonly write: (event: string, facts?: LogFacts, error?: unknown) => void;
}

const WRITER = 'worker';
const FILE_LIMIT = 1024 * 1024;
const OLDER_FILES = 3;
const ENTRY_LIMIT = 64 * 1024;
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

export function createLog({ folder, version, now }: LogOptions): WorkerLog {
  const file = path.join(folder, nameOf(0));
  let said = false;

  const append = (event: string, rest: string, at: number) => {
    const entry = limited(`${new Date(at).toISOString()} ${WRITER} ${version} ${event}${rest}\n`);
    try {
      fs.mkdirSync(folder, { recursive: true, mode: OWNER_FOLDER });
      const size = sizeOf(file);
      if (size > 0 && size + Buffer.byteLength(entry) > FILE_LIMIT) rotate(folder);
      fs.appendFileSync(file, entry, { mode: OWNER_FILE });
    } catch (error) {
      if (!said) console.log(`the log cannot be written: ${file}: ${(error as Error).message}`);
      said = true;
    }
  };
  const write: WorkerLog['write'] = (event, facts = {}, error) => {
    try {
      const secrets = accessKey(folder);
      const said = Object.entries(facts)
        .map(([name, value]) => ` ${name}=${clean(String(value), secrets).replace(/[\u0000-\u001f]+/g, ' ')}`);
      const full = error === undefined ? '' : clean(errorText(error), secrets);
      append(event, `${said.join('')}${full && `\n${full.replace(/^/gm, '  ')}`}`, now());
    } catch (failure) {
      console.log(`the log could not take "${event}": ${String(failure)}`);
    }
  };

  return { write };
}
