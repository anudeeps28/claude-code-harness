// Which files a step changed: git's changed-file list of the work folder, with each file's size and time, and the
// commit HEAD names. One look is kept per run and a shell command is compared with it, because the command may be
// over before the worker reads its line. Files git ignores are not seen.
// The rule for that look: a file may be listed once too often, never lost, and looking never piles up. So it moves
// on only while no shell command is running, and only to a look during which none began.
import fs from 'node:fs';
import path from 'node:path';
import { runGit } from './git.js';

export interface Snapshot {
  readonly dir: string;
  // null when there is no commit yet.
  readonly head: string | null;
  // Path relative to `dir`, with "/" -> the file's size and times as they were.
  readonly files: ReadonlyMap<string, string>;
}

interface Look {
  readonly after: Snapshot | null;
  readonly files: readonly string[];
}

const warn = (problem: string): void => console.warn(`steps: ${problem}`);

// The path with its links resolved, also for a file that is not there (yet, or any more).
function realOf(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realOf(parent), path.basename(file));
  }
}

const relativeTo = (dir: string, file: string): string => path.relative(realOf(dir), realOf(path.resolve(dir, file))).split(path.sep).join('/');

async function signature(file: string): Promise<string> {
  try {
    const info = await fs.promises.lstat(file);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return 'gone';
  }
}

async function signatures(dir: string, names: readonly string[]): Promise<ReadonlyMap<string, string>> {
  const entries = await Promise.all(names.map(async (name): Promise<[string, string]> => [name, await signature(path.join(dir, name))]));
  return new Map(entries);
}

// The names of a `-z` list. The last part is empty, or cut off when the output passed the buffer.
const namesOf = (stdout: string): readonly string[] => stdout.split('\0').slice(0, -1);

// The paths git lists as changed or untracked under `dir`; null when git cannot say.
async function changedNames(dir: string): Promise<readonly string[] | null> {
  const prefix = await runGit(dir, ['rev-parse', '--show-prefix']);
  // No optional locks: a status that rewrites the index would get in the way of the run's own git commands.
  const status = await runGit(dir, ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.']);
  if (prefix.code !== 0 || status.code !== 0) return null;
  const skip = prefix.stdout.trim().length;
  return namesOf(status.stdout).map((entry) => entry.slice(3 + skip));
}

export async function takeSnapshot(dir: string): Promise<Snapshot | null> {
  const names = await changedNames(dir);
  if (names === null) {
    warn(`git could not list the changes in ${dir}, so no changed files are recorded`);
    return null;
  }
  const head = await runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return { dir, head: head.code === 0 ? head.stdout.trim() : null, files: await signatures(dir, names) };
}

// The files under `dir` that differ between the two commits: what a commit, a branch switch or a pull moved over.
// Where there was no commit before, those are all the files of the new one.
async function movedByHead(before: Snapshot, after: Snapshot): Promise<readonly string[]> {
  if (after.head === null || before.head === after.head) return [];
  const compare = before.head === null
    ? ['ls-tree', '-r', '--name-only', '-z', after.head]
    : ['diff', '--name-only', '-z', '--no-renames', '--relative', before.head, after.head];
  const diff = await runGit(before.dir, [...compare, '--', '.']);
  if (diff.code === 0) return namesOf(diff.stdout);
  warn(`git could not compare two commits in ${before.dir}, so committed files are not recorded`);
  return [];
}

// What changed on disk since `before`. A file that was already changed and was only committed is not listed.
async function lookAgain(before: Snapshot): Promise<Look> {
  const after = await takeSnapshot(before.dir);
  if (after === null) return { after, files: [] };
  const names = new Set([...before.files.keys(), ...(await movedByHead(before, after))]);
  const left = await signatures(before.dir, [...names].filter((name) => !after.files.has(name)));
  const now = new Map([...after.files, ...left]);
  return { after, files: [...now].filter(([name, seen]) => before.files.get(name) !== seen).map(([name]) => name).sort() };
}

// For the tests: one comparison, outside a run.
export async function changedSince(before: Snapshot): Promise<readonly string[]> {
  return (await lookAgain(before)).files;
}

// The one look a run keeps at its work folder. Each call takes its turn behind the ones made before it.
export interface FolderWatch {
  // Settles when every look asked for so far is taken.
  settled(): Promise<unknown>;
  // Looks now if the work folder has not been looked at: at the run's start, or when the run has moved to another.
  // Nothing is done while a shell command runs, which is compared with the folder it started in.
  ensure(): void;
  // Looks again: what has changed by now is not the next command's. Calls that are still waiting share one look.
  refresh(): Promise<unknown>;
  // An edit tool wrote these files: gives their names in the work folder. They are not the next command's.
  wrote(files: readonly string[]): Promise<readonly string[]>;
  // A shell command has begun.
  began(): void;
  // A shell command has ended: what changed since the last look.
  changed(): Promise<readonly string[]>;
}

// The shell commands of the run: how many have not ended, and how many have ever begun.
interface Shells {
  running: number;
  begun: number;
}

type Looking = (look: (last: Snapshot | null) => Promise<Snapshot | null>) => Promise<Snapshot | null>;

interface Chain {
  readonly next: Looking;
  settled(): Promise<Snapshot | null>;
}

// One look after another. A look that fails leaves the last one as it was.
function createChain(): Chain {
  let seen: Promise<Snapshot | null> = Promise.resolve(null);
  return {
    settled: () => seen,
    next: (look) =>
      (seen = seen.then((last) =>
        look(last).catch((error: unknown) => {
          warn(`the work folder was not looked at: ${(error as Error).message}`);
          return last;
        }),
      )),
  };
}

// At most one look waits to start. A command that begins before a look is done makes that look worth nothing.
function refresher(next: Looking, shells: Shells, fresh: () => Promise<Snapshot | null>): () => Promise<unknown> {
  let waiting: { readonly begun: number; readonly done: Promise<unknown> } | null = null;
  return () => {
    if (shells.running > 0) return Promise.resolve();
    const { begun } = shells;
    if (waiting?.begun === begun) return waiting.done;
    const done = next(async (last) => {
      if (waiting?.begun === begun) waiting = null;
      if (shells.begun !== begun) return last;
      const taken = await fresh();
      return shells.begun === begun ? (taken ?? last) : last;
    });
    waiting = { begun, done };
    return done;
  };
}

export function watchFolder(dir: () => Promise<string>): FolderWatch {
  const { next, settled } = createChain();
  const shells: Shells = { running: 0, begun: 0 };
  const fresh = async (): Promise<Snapshot | null> => takeSnapshot(await dir());
  const ensure = (): void => {
    if (shells.running > 0) return;
    void next(async (last) => (last !== null && last.dir === (await dir()) ? last : ((await fresh()) ?? last)));
  };
  return {
    settled,
    ensure,
    refresh: refresher(next, shells, fresh),
    wrote: (files) => {
      const names = dir().then((folder) => files.map((file) => relativeTo(folder, file)));
      void next(async (last) => (last === null ? null : { ...last, files: new Map([...last.files, ...(await signatures(last.dir, await names))]) }));
      ensure();
      return names;
    },
    began: () => {
      ensure();
      shells.running += 1;
      shells.begun += 1;
    },
    changed: () => {
      shells.running -= 1;
      const alone = shells.running === 0;
      const { begun } = shells;
      let files: readonly string[] = [];
      void next(async (last) => {
        if (last === null) return fresh();
        const look = await lookAgain(last);
        files = look.files;
        return alone && shells.begun === begun ? (look.after ?? last) : last;
      });
      // The run may have moved to another folder, where the next command starts.
      ensure();
      return settled().then(() => files);
    },
  };
}
