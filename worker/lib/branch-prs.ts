// The PRs of a branch, as the project's get-branch-prs.sh says (get-merged-pr.sh where it is not installed). Anything but
// the agreed JSON is a failure, and a failure keeps the last answer. An answer is asked again after 5 minutes.
import path from 'node:path';
import { findFirstPlatformScript, runShellScript } from './harness-scripts.js';
import { mergedRows } from './merged-prs.js';
import { announce, hurry, inTurn, keptFor } from './platform-lookup.js';
import type { Project } from './projects.js';
import { isPr, isPrState, readPrsFile, writePrsAnswer } from './prs-file.js';
import type { Pr, PrAnswer, StoredAnswer } from './prs-file.js';

export type { Pr, PrAnswer } from './prs-file.js';

const BRANCH_SCRIPT = 'get-branch-prs.sh';
const MERGED_SCRIPT = 'get-merged-pr.sh';
// What the scripts of the platform `none` say: there is no code platform, which is no failure.
const NO_PLATFORM = 'No code platform configured';

// 'none' when there is no code platform to ask, 'failed' when it could not be asked.
type Said = Pick<PrAnswer, 'prs' | 'complete'> | 'none' | 'failed';

interface Entry {
  readonly answer?: PrAnswer;
  // When it was last asked (ms), answered or not.
  readonly attempted: number;
  readonly failed: boolean;
  // A lookup has ended: something is known, if only that there is nothing to know.
  readonly settled?: boolean;
  // The last answer was that there is no code platform to ask.
  readonly none?: boolean;
  readonly running?: Promise<void>;
}

const NEVER: Entry = { attempted: 0, failed: false };

let entries: ReadonlyMap<string, Entry> = new Map();
let home: string | null = null;
let problem: string | undefined;

const keyOf = (projectPath: string, branch: string): string => `${projectPath}\n${branch}`;
const entryOf = (project: Project, branch: string): Entry => entries.get(keyOf(project.path, branch)) ?? NEVER;
// Its name in the line of the lookups.
const lineKey = (project: Project, branch: string): string => `prs\n${keyOf(project.path, branch)}`;
const put = (key: string, entry: Entry): void => void (entries = new Map([...entries, [key, entry]]));

// Where the answers are kept, read at once; null when the worker stops. A new worker shows them and asks again.
export function keepPrAnswersIn(folder: string | null): void {
  home = folder;
  const read = folder === null ? { answers: [] } : readPrsFile(folder);
  problem = read.problem;
  entries = new Map(read.answers.map(({ project, branch, ...answer }) =>
    [keyOf(project, branch), { ...NEVER, answer }]));
}

export const prsWarnings = (): readonly string[] => (problem === undefined ? [] : [problem]);

// Every field a branch PR must have; an open or closed one may come without its last commit.
function isBranchPr(value: unknown): value is Pr {
  if (!isPr(value) || !isPrState(value.state)) return false;
  return typeof value.base === 'string' && typeof value.createdAt === 'string' && (value.state !== 'merged' || value.mergedAt !== null);
}

// A PR without a last commit has ''; a merged one then proves nothing (work-proof.ts).
const withHead = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? { ...value, headSha: (value as { headSha?: unknown }).headSha ?? '' } : value;

const onlyPr = ({ number, state, headSha, base, createdAt, mergedAt }: Pr): Pr => ({ number, state, headSha, base, createdAt, mergedAt });

function branchList(text: string): readonly Pr[] | null {
  try {
    const list: unknown = JSON.parse(text);
    const prs = Array.isArray(list) ? list.map(withHead) : null;
    return prs !== null && prs.every(isBranchPr) ? prs.map(onlyPr) : null;
  } catch {
    return null;
  }
}

// get-merged-pr.sh lists merged PRs only, with no state and no base.
const mergedList = (text: string): readonly Pr[] | null =>
  mergedRows(text)?.map((row): Pr => ({ ...row, state: 'merged', base: null, createdAt: null })) ?? null;

function parse(text: string, complete: boolean): Said {
  const prs = complete ? branchList(text) : mergedList(text);
  return prs === null ? 'failed' : { prs, complete };
}

async function lookUp(project: Project, branch: string): Promise<Said> {
  const script = findFirstPlatformScript(project.path, [BRANCH_SCRIPT, MERGED_SCRIPT]);
  if (script === null) return 'none';
  const name = path.basename(script);
  const run = await runShellScript(project.path, script, [branch]);
  if (run.code !== 0 && run.stderr.includes(NO_PLATFORM)) return 'none';
  const said = run.code === 0 ? parse(run.stdout, name === BRANCH_SCRIPT) : 'failed';
  if (said === 'failed') console.warn(`pull requests: ${name} for ${project.id} failed (code ${run.code}): ${run.stderr.trim()}`);
  return said;
}

// Every answer this worker has.
const inMemory = (): readonly StoredAnswer[] => [...entries].flatMap(([key, { answer }]) => {
  const [project = '', branch = ''] = key.split('\n');
  return answer === undefined ? [] : [{ project, branch, ...answer }];
});

// The warning about the file goes once the file has been written again.
function store(project: Project, branch: string, answer: PrAnswer): void {
  if (home === null) return;
  try {
    const damaged = writePrsAnswer(home, { project: project.path, branch, ...answer }, inMemory());
    if (damaged !== undefined) console.warn(`pull requests: ${damaged}`);
    problem = undefined;
  } catch (error) {
    console.warn(`pull requests: the answer for ${project.id} was not saved: ${(error as Error).message}`);
  }
}

// What a card shows of an entry, to tell whether it changed.
const shown = ({ answer, failed }: Entry): string => JSON.stringify([answer?.prs, answer?.complete, failed]);

const hasScript = ({ path: dir }: Project): boolean => findFirstPlatformScript(dir, [BRANCH_SCRIPT, MERGED_SCRIPT]) !== null;

function settle(project: Project, branch: string, asked: number, said: Said): void {
  const key = keyOf(project.path, branch);
  const before = entries.get(key) ?? NEVER;
  const answer = typeof said === 'string' ? before.answer : { ...said, asked };
  const after: Entry = { attempted: asked, failed: said === 'failed', none: said === 'none', settled: true, ...(answer === undefined ? {} : { answer }) };
  put(key, after);
  if (typeof said !== 'string') store(project, branch, { ...said, asked });
  // The end of the first lookup is news too where there was one to wait for: until then a card asks nothing.
  if (shown(before) !== shown(after) || (before.settled !== true && hasScript(project))) announce(project.id);
}

function start(project: Project, branch: string): Promise<void> {
  const asked = Date.now();
  const running = inTurn<Said>(lineKey(project, branch), () => lookUp(project, branch), 'failed')
    .catch((error: unknown): Said => {
      console.warn(`pull requests: ${project.id}: ${(error as Error).message}`);
      return 'failed';
    })
    .then((said) => settle(project, branch, asked, said));
  put(keyOf(project.path, branch), { ...entryOf(project, branch), attempted: asked, running });
  return running;
}

// The lookup that is on, or a new one when the last is too old, or older than `since` (ms).
function refresh(project: Project, branch: string, since?: number): Promise<void> | undefined {
  const { running, attempted } = entryOf(project, branch);
  if (running !== undefined) return running;
  const now = Date.now();
  const overtaken = since !== undefined && since > attempted && since <= now;
  return overtaken || now - attempted >= keptFor() ? start(project, branch) : undefined;
}

// What is known now, with a lookup started when it is due; it never waits. `branch` is a checked branch name.
export function peekPrs(project: Project, branch: string, since?: number): PrAnswer | undefined {
  void refresh(project, branch, since);
  return entryOf(project, branch).answer;
}

// The answer, after the lookup that is due.
export async function askPrs(project: Project, branch: string, since?: number): Promise<PrAnswer | undefined> {
  const on = refresh(project, branch, since);
  hurry(lineKey(project, branch));
  await on;
  return entryOf(project, branch).answer;
}

// The last lookup failed and there is no answer young enough to go by.
export function notAsked(project: Project, branch: string): boolean {
  const { failed, answer } = entryOf(project, branch);
  return failed && (answer === undefined || Date.now() - answer.asked >= keptFor());
}

// The first lookup of the branch is on: nothing is known yet, not even that it cannot be asked. Never with no script.
export function firstLookupOn(project: Project, branch: string): boolean {
  const { running, settled, answer } = entryOf(project, branch);
  return running !== undefined && settled !== true && answer === undefined && hasScript(project);
}

// There is no way to look PRs up at all: no script, or the platform `none`. A lookup that is still on or failed says
// nothing of that.
export function noLookup(project: Project, branch: string | null): boolean {
  return !hasScript(project) || (branch !== null && entryOf(project, branch).none === true);
}

export const knownPrs = (project: Project, branch: string): PrAnswer | undefined => entryOf(project, branch).answer;
