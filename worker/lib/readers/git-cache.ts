// How git is run for the proofs: a few programs at once, answers about fixed commits kept until their tips have gone, and
// a failure said in the log.
import { runGit } from '../git.js';
import type { GitRun } from '../git.js';

const AT_ONCE = 8;
const COMMAND_SHOWN = 200;

// A line of its own: only `most` of the works given to it run at once, the others wait their turn.
export function atMost(most: number): <T>(work: () => Promise<T>) => Promise<T> {
  let on = 0;
  let waiting: readonly (() => void)[] = [];
  return async (work) => {
    if (on >= most) await new Promise<void>((resolve) => (waiting = [...waiting, resolve]));
    else on += 1;
    try {
      return await work();
    } finally {
      const [next, ...rest] = waiting;
      waiting = rest;
      if (next === undefined) on -= 1;
      else next();
    }
  };
}

// Many Features are looked at together: only a few git programs run at once. `work` runs one git program at a time. None
// that goes to the network takes a turn here, as a slow origin would hold up every reading.
export const limited = atMost(AT_ONCE);

export const git = (dir: string, args: readonly string[], options: Parameters<typeof runGit>[2] = {}): Promise<GitRun> =>
  limited(() => runGit(dir, args, options));

// The commands that failed and have not worked since, so that each is said once.
let failing: ReadonlySet<string> = new Set();

// Says in the log that the command failed in `dir`, unless it has said so since the command last worked.
export function noted(dir: string, args: readonly string[], run: GitRun, failed: boolean): void {
  const key = [dir, ...args].join('\n');
  if (failed && !failing.has(key)) {
    const command = args.join(' ').slice(0, COMMAND_SHOWN);
    console.warn(`git: in ${dir}, git ${command} failed (code ${run.code}): ${(run.stderr ?? '').trim()}`);
  }
  if (failed === failing.has(key)) return;
  failing = new Set(failed ? [...failing, key] : [...failing].filter((other) => other !== key));
}

export interface Question {
  readonly dir: string;
  // What is asked: with `dir`, the key of the kept answer.
  readonly key: readonly string[];
  // The commits the answer belongs to: it is dropped once a branch has left one of them.
  readonly of: readonly string[];
}

interface Kept {
  readonly dir: string;
  readonly of: readonly string[];
  readonly answer: Promise<unknown>;
}

// Written to in place: many questions are asked at once, and a copy for each would cost more than the git it saves.
const kept = new Map<string, Kept>();

// Runs `work` once for a question; a null answer is not kept.
export function once<T>({ dir, key, of }: Question, work: () => Promise<T | null>): Promise<T | null> {
  const name = [dir, ...key].join('\n');
  const found = kept.get(name);
  if (found !== undefined) return found.answer as Promise<T | null>;
  const answer = work().then((value) => {
    if (value === null) kept.delete(name);
    return value;
  });
  kept.set(name, { dir, of, answer });
  return answer;
}

// The commit each branch was at when `dir`'s branches were last listed.
let listed: ReadonlyMap<string, ReadonlySet<string>> = new Map();

// Drops the answers that belong to a commit which no branch of `dir` is at any more.
export function branchesAt(dir: string, ids: Iterable<string>): void {
  const now = new Set(ids);
  const gone = new Set([...(listed.get(dir) ?? [])].filter((id) => !now.has(id)));
  listed = new Map([...listed, [dir, now]]);
  if (gone.size === 0) return;
  for (const [name, entry] of kept) {
    if (entry.dir === dir && entry.of.some((id) => gone.has(id))) kept.delete(name);
  }
}
