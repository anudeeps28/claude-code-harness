// The fetch of a project's base for the proofs (lib/proof.ts): an older get-merged-pr.sh names no base, and this clone's
// origin/<base> may be from before the merge. A branch's answer has it fetched once.
import { fetchBase } from './git-update.js';
import { announce } from './platform-lookup.js';
import type { Project } from './projects.js';
import { git } from './readers/git-cache.js';

export interface AnswerAsked {
  readonly branch: string;
  // When the answer that lists the PR was asked (ms).
  readonly asked: number;
}

interface Fetch {
  readonly asked: number;
  readonly done: Promise<boolean>;
}

let fetches: ReadonlyMap<string, Fetch> = new Map();

async function fetch(project: Project, base: string): Promise<boolean> {
  // With no origin there is nothing to fetch, and nothing has failed.
  if ((await git(project.path, ['remote', 'get-url', 'origin'])).code !== 0) return false;
  // Takes no turn from the readings (readers/git-cache.ts): a slow origin must not hold up a board.
  const run = await fetchBase(project.path, base);
  if (run.code !== 0) console.warn(`git: ${base} of ${project.id} could not be fetched from origin: ${(run.stderr ?? '').trim()}`);
  // Said once, by the fetch itself: who only looks would otherwise be told on every look.
  else announce(project.id);
  return run.code === 0;
}

// `<dir>\n<base>` -> the fetch of it that is on, for every branch that waits for it.
let running: ReadonlyMap<string, Promise<boolean>> = new Map();

function fetchOnce(project: Project, base: string): Promise<boolean> {
  const key = `${project.path}\n${base}`;
  const on = running.get(key);
  if (on !== undefined) return on;
  const done = fetch(project, base)
    .catch((error: unknown) => {
      console.warn(`git: ${base} of ${project.id} could not be fetched from origin: ${(error as Error).message}`);
      return false;
    })
    .finally(() => (running = new Map([...running].filter(([other]) => other !== key))));
  running = new Map([...running, [key, done]]);
  return done;
}

// True when origin's base has been fetched for this answer. `base` is a checked branch name.
export function fetchBaseFor(project: Project, base: string, { branch, asked }: AnswerAsked): Promise<boolean> {
  const key = `${project.path}\n${base}\n${branch}`;
  const before = fetches.get(key);
  if (before?.asked === asked) return before.done;
  const done = fetchOnce(project, base);
  fetches = new Map([...fetches, [key, { asked, done }]]);
  return done;
}
