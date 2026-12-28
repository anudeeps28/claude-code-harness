// Whether a branch has a merged PR, as the project's get-merged-pr.sh says, and anything but the agreed JSON is a failure.
// A "merged" answer is kept in memory as long as the worker runs, any other for 5 minutes. For the history cleanup
// (lib/history-merged.ts): the board and the start go by lib/branch-prs.ts.
import { findPlatformScript, runShellScript } from './harness-scripts.js';
import { announce, hurry, inTurn, keptFor } from './platform-lookup.js';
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
}

export { dropWaitingLookups, keepAnswersFor as keepMergedAnswersFor, KEPT_MS } from './platform-lookup.js';

const SCRIPT = 'get-merged-pr.sh';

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
export interface MergedRow {
  readonly number: number;
  // '' for a PR that comes without its last commit.
  readonly headSha: string;
  readonly mergedAt: string;
}

function rowOf(value: unknown): MergedRow | null {
  const pr = value as { number?: unknown; headSha?: unknown; mergedAt?: unknown } | null;
  const headSha = pr?.headSha ?? '';
  if (!Number.isInteger(pr?.number) || typeof headSha !== 'string' || typeof pr?.mergedAt !== 'string') return null;
  return { number: pr.number as number, headSha, mergedAt: pr.mergedAt };
}

// What get-merged-pr.sh prints, or null when the text is not the agreed JSON.
export function mergedRows(text: string): readonly MergedRow[] | null {
  try {
    const list: unknown = JSON.parse(text);
    const rows = Array.isArray(list) ? list.map(rowOf) : null;
    return rows !== null && rows.every((row) => row !== null) ? rows : null;
  } catch {
    return null;
  }
}

function mergedPr({ headSha, mergedAt }: MergedRow): MergedPr {
  const at = Date.parse(mergedAt);
  return { headSha, ...(Number.isNaN(at) ? {} : { at }) };
}

function parse(text: string): Answer {
  const rows = mergedRows(text);
  if (rows === null) return { state: 'failed' };
  return rows.length > 0 ? { state: 'merged', prs: rows.map(mergedPr) } : { state: 'open' };
}

async function lookUp(project: Project, branch: string): Promise<Answer> {
  const script = findPlatformScript(project.path, SCRIPT);
  if (script === null) return { state: 'failed' };
  const run = await runShellScript(project.path, script, [branch]);
  if (run.code === 0) return parse(run.stdout);
  console.warn(`blockers: ${SCRIPT} for ${project.id} exited with code ${run.code}: ${run.stderr.trim()}`);
  return { state: 'failed' };
}

const keyOf = (project: Project, branch: string): string => `${project.path}\n${branch}`;

const isFresh = ({ running, settled, doubted, at }: Kept): boolean =>
  running || (settled?.state === 'merged' && doubted !== true) || Date.now() - at < keptFor();

// Its name in the line of the lookups.
const lineKey = (project: Project, branch: string): string => `merged\n${keyOf(project, branch)}`;

function entryFor(project: Project, branch: string): Kept {
  const key = keyOf(project, branch);
  const found = kept.get(key);
  if (found !== undefined && isFresh(found)) return found;
  const before = found?.settled;
  const answer = inTurn<Answer>(lineKey(project, branch), () => lookUp(project, branch), { state: 'failed' })
    .catch((error: unknown): Answer => {
      console.warn(`blockers: ${SCRIPT} for ${project.id}: ${(error as Error).message}`);
      return { state: 'failed' };
    })
    // A failed lookup never takes back a "merged" that is known.
    .then((said) => (said.state === 'failed' && before?.state === 'merged' ? before : said));
  const entry: Kept = { running: true, at: Date.now(), answer, ...(before === undefined ? {} : { settled: before }) };
  kept = new Map([...kept, [key, entry]]);
  void answer.then((settled) => {
    kept = new Map([...kept, [key, { running: false, at: Date.now(), answer, settled }]]);
    if (JSON.stringify(before) !== JSON.stringify(settled)) announce(project.id);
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
  const { answer } = entryFor(project, branch);
  hurry(lineKey(project, branch));
  return answer;
}

// What is known now, with a lookup started when nothing fresh is kept; it never waits.
export function peekMerged(project: Project, branch: string): Answer | undefined {
  return entryFor(project, branch).settled;
}
