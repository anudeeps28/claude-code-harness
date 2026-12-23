// Whether a branch has a merged PR, as the project's get-merged-pr.sh says, and anything but the agreed JSON is a failure.
// A "merged" answer is kept in memory as long as the worker runs, any other for 5 minutes. Only a few lookups run at once.
import { findPlatformScript, runShellScript } from './harness-scripts.js';
import type { Project } from './projects.js';

export interface MergedPr {
  // The last commit of the PR.
  readonly headSha: string;
  // When it was merged (ms), when the script's date can be read.
  readonly at?: number;
}

export interface Answer {
  readonly state: 'merged' | 'open' | 'failed';
  // The merged PRs, when it is merged.
  readonly prs?: readonly MergedPr[];
  // Why it failed, in words for the card.
  readonly why?: string;
}

export const KEPT_MS = 5 * 60 * 1000;
const AT_ONCE = 4;
const SCRIPT = 'get-merged-pr.sh';

let keptMs = KEPT_MS;

// Only a test shortens it.
export function keepMergedAnswersFor(ms: number): void {
  keptMs = ms;
}

interface Kept {
  readonly running: boolean;
  // When the answer came.
  readonly at: number;
  readonly answer: Promise<Answer>;
  readonly settled?: Answer;
  // The merged PRs did not include the one that was looked for, so they are asked again in time.
  readonly doubted?: boolean;
}

let kept: ReadonlyMap<string, Kept> = new Map();
let listeners: ReadonlySet<(project: string) => void> = new Set();

// Called with the project id when a lookup gives an answer that was not known before.
export function onMergedAnswer(listener: (project: string) => void): () => void {
  listeners = new Set([...listeners, listener]);
  return () => {
    listeners = new Set([...listeners].filter((other) => other !== listener));
  };
}

function isPr(value: unknown): boolean {
  const pr = value as { number?: unknown; headSha?: unknown; mergedAt?: unknown } | null;
  return Number.isInteger(pr?.number) && typeof pr?.headSha === 'string' && typeof pr.mergedAt === 'string';
}

function mergedPr({ headSha, mergedAt }: { readonly headSha: string; readonly mergedAt: string }): MergedPr {
  const at = Date.parse(mergedAt);
  return { headSha, ...(Number.isNaN(at) ? {} : { at }) };
}

function parse(text: string): Answer {
  try {
    const list: unknown = JSON.parse(text);
    if (Array.isArray(list) && list.every(isPr)) {
      return list.length > 0 ? { state: 'merged', prs: list.map(mergedPr) } : { state: 'open' };
    }
  } catch {
    // Falls through: not the agreed JSON.
  }
  return { state: 'failed', why: `${SCRIPT} gave no list of merged PRs` };
}

async function lookUp(project: Project, branch: string): Promise<Answer> {
  const script = findPlatformScript(project.path, SCRIPT);
  if (script === null) return { state: 'failed', why: `${SCRIPT} is not installed: update the harness` };
  const run = await runShellScript(project.path, script, [branch]);
  if (run.code === 0) return parse(run.stdout);
  console.warn(`blockers: ${SCRIPT} for ${project.id} exited with code ${run.code}: ${run.stderr.trim()}`);
  return { state: 'failed', why: 'the merge check failed' };
}

let lookingUp = 0;
// Each is told whether to run: false when it is dropped.
let waiting: readonly ((run: boolean) => void)[] = [];

async function inTurn(work: () => Promise<Answer>): Promise<Answer> {
  if (lookingUp < AT_ONCE) lookingUp += 1;
  else if (!(await new Promise<boolean>((resolve) => (waiting = [...waiting, resolve])))) {
    return { state: 'failed', why: 'the worker is stopping' };
  }
  try {
    return await work();
  } finally {
    // The turn goes to the next one that waits.
    const [next, ...rest] = waiting;
    waiting = rest;
    if (next === undefined) lookingUp -= 1;
    else next(true);
  }
}

// For a stop of the worker: a lookup that has not begun never does.
export function dropWaitingLookups(): void {
  const dropped = waiting;
  waiting = [];
  for (const drop of dropped) {
    drop(false);
  }
}

const keyOf = (project: Project, branch: string): string => `${project.path}\n${branch}`;

const isFresh = ({ running, settled, doubted, at }: Kept): boolean =>
  running || (settled?.state === 'merged' && doubted !== true) || Date.now() - at < keptMs;

function entryFor(project: Project, branch: string): Kept {
  const key = keyOf(project, branch);
  const found = kept.get(key);
  if (found !== undefined && isFresh(found)) return found;
  const before = found?.settled;
  const answer = inTurn(() => lookUp(project, branch))
    .catch((error: unknown): Answer => ({ state: 'failed', why: (error as Error).message }))
    // A failed lookup never takes back a "merged" that is known.
    .then((said) => (said.state === 'failed' && before?.state === 'merged' ? before : said));
  const entry: Kept = { running: true, at: Date.now(), answer, ...(before === undefined ? {} : { settled: before }) };
  kept = new Map([...kept, [key, entry]]);
  void answer.then((settled) => {
    kept = new Map([...kept, [key, { running: false, at: Date.now(), answer, settled }]]);
    if (JSON.stringify(before) !== JSON.stringify(settled)) for (const listener of listeners) listener(project.id);
  });
  return entry;
}

// For a "merged" answer that does not hold the PR that was looked for: it is kept no longer than any other.
export function doubtMerged(project: Project, branch: string): void {
  const key = keyOf(project, branch);
  const found = kept.get(key);
  if (found !== undefined) kept = new Map([...kept, [key, { ...found, doubted: true }]]);
}

// A name that starts with `-` would be read as an option by the program it is given to.
export const isLookupBranch = (branch: string): boolean => /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(branch);

// The answer, waiting for it when none is kept. `branch` is a checked branch name.
export function askMerged(project: Project, branch: string): Promise<Answer> {
  return entryFor(project, branch).answer;
}

// What is known now, with a lookup started when nothing fresh is kept; it never waits.
export function peekMerged(project: Project, branch: string): Answer | undefined {
  return entryFor(project, branch).settled;
}
