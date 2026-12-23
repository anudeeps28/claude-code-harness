// Whether a branch has a merged PR, as the project's get-merged-pr.sh says. An answer, a failed one too, is kept in memory
// for 5 minutes, and anything but the agreed JSON is a failure.
import { findPlatformScript, runShellScript } from './harness-scripts.js';
import type { Project } from './projects.js';

export interface Answer {
  readonly state: 'merged' | 'open' | 'failed';
  // When the last of them was merged (ms), when it is merged and the script's date can be read.
  readonly at?: number;
  // Why it failed, in words for the card.
  readonly why?: string;
}

export const KEPT_MS = 5 * 60 * 1000;
const SCRIPT = 'get-merged-pr.sh';

let keptMs = KEPT_MS;

// Only a test shortens it.
export function keepMergedAnswersFor(ms: number): void {
  keptMs = ms;
}

interface Kept {
  // When the lookup was started.
  readonly at: number;
  readonly answer: Promise<Answer>;
  readonly settled?: Answer;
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

function merged(prs: readonly { readonly mergedAt: string }[]): Answer {
  const times = prs.map((pr) => Date.parse(pr.mergedAt)).filter((at) => !Number.isNaN(at));
  return { state: 'merged', ...(times.length === 0 ? {} : { at: Math.max(...times) }) };
}

function parse(text: string): Answer {
  try {
    const list: unknown = JSON.parse(text);
    if (Array.isArray(list) && list.every(isPr)) return list.length > 0 ? merged(list as readonly { mergedAt: string }[]) : { state: 'open' };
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

function entryFor(project: Project, branch: string): Kept {
  const key = `${project.path}\n${branch}`;
  const found = kept.get(key);
  if (found !== undefined && Date.now() - found.at < keptMs) return found;
  const at = Date.now();
  const answer = lookUp(project, branch).catch((error: unknown): Answer => ({ state: 'failed', why: (error as Error).message }));
  const entry: Kept = { at, answer, ...(found?.settled === undefined ? {} : { settled: found.settled }) };
  kept = new Map([...kept, [key, entry]]);
  void answer.then((settled) => {
    kept = new Map([...kept, [key, { at, answer, settled }]]);
    if (found?.settled?.state !== settled.state) for (const listener of listeners) listener(project.id);
  });
  return entry;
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
