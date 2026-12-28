// How git is run for the proofs: a few programs at once, answers about fixed commits kept until their tips have gone, and
// a failure said in the log.
import { runGit } from '../git.js';
import type { GitRun } from '../git.js';

const AT_ONCE = 8;
const COMMAND_SHOWN = 200;
// A long history takes longer than any other reading; one that failed is left alone for a while, as each try may cost
// all that time.
export const HISTORY_TIMEOUT_MS = 30000;
export const HISTORY_FAILED_MS = 5 * 60 * 1000;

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
  // Those of them that are a branch's tip, for an answer too big to keep for one that has gone: who asks after that
  // gets it, and it is not kept.
  readonly tips?: readonly string[];
  // How long a null answer is kept; without this it is not kept.
  readonly failedForMs?: number;
}

interface Kept {
  readonly dir: string;
  readonly of: readonly string[];
  readonly answer: Promise<unknown>;
  // Set on a kept null answer: when it is asked again.
  readonly failedUntil?: number;
}

// Written to in place: many questions are asked at once, and a copy for each would cost more than the git it saves.
const kept = new Map<string, Kept>();

// The commit each branch was at when `dir`'s branches were last listed, and those that a branch has left since.
let listed: ReadonlyMap<string, ReadonlySet<string>> = new Map();
let left: ReadonlyMap<string, ReadonlySet<string>> = new Map();

// Runs `work` once for a question; a null answer is kept only for `failedForMs`.
export function once<T>(question: Question, work: () => Promise<T | null>): Promise<T | null> {
  const { dir, key, of, tips = [], failedForMs } = question;
  const name = [dir, ...key].join('\n');
  const found = kept.get(name);
  if (found !== undefined && !(found.failedUntil !== undefined && Date.now() >= found.failedUntil)) {
    return found.answer as Promise<T | null>;
  }
  const answer: Promise<T | null> = work().then((value) => {
    // Dropped while it was worked out.
    if (kept.get(name)?.answer !== answer) return value;
    const gone = tips.some((tip) => left.get(dir)?.has(tip));
    if (gone || (value === null && failedForMs === undefined)) kept.delete(name);
    else if (value === null) kept.set(name, { dir, of, answer, failedUntil: Date.now() + (failedForMs as number) });
    return value;
  });
  kept.set(name, { dir, of, answer });
  return answer;
}

// Whether a kept null answer of `dir` to a question that starts with `kind` is still in force.
export function failedNow(dir: string, kind: string): boolean {
  const start = `${dir}\n${kind}\n`;
  return [...kept].some(([name, { failedUntil }]) => failedUntil !== undefined && Date.now() < failedUntil && name.startsWith(start));
}

// Drops the answers that belong to a commit which no branch of `dir` is at any more.
export function branchesAt(dir: string, ids: Iterable<string>): void {
  const now = new Set(ids);
  const gone = new Set([...(listed.get(dir) ?? [])].filter((id) => !now.has(id)));
  listed = new Map([...listed, [dir, now]]);
  left = new Map([...left, [dir, new Set([...(left.get(dir) ?? []), ...gone].filter((id) => !now.has(id)))]]);
  if (gone.size === 0) return;
  for (const [name, entry] of kept) {
    if (entry.dir === dir && entry.of.some((id) => gone.has(id))) kept.delete(name);
  }
}
