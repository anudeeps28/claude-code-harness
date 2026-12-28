// The Feature detail behind GET /api/features/<project>/<fid>.
import fs from 'node:fs';
import path from 'node:path';
import { featureActivity } from './activity.js';
import type { ActivityEvent } from './activity.js';
import { HttpError } from './http-json.js';
import { loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import type { BoardCard } from './board-types.js';
import { runParts } from './detail-run.js';
import type { RunParts } from './detail-run.js';
import type { AtWork } from './at-work.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { gateOf } from './gate.js';
import type { GateView } from './gate.js';
import type { Question } from './readers/questions.js';
import { questionsOf } from './run-questions.js';
import type { RunEntry } from './runs-file.js';
import { branchChanges, compareBase, isBranchName, runGit } from './git.js';
import { peekProof, putRight } from './proof.js';
import type { Proof } from './proof.js';
import { startedInTerminal, workBegun } from './board-classify.js';
import { hasStarted } from './board-place.js';
import type { RunSigns } from './board-place.js';
import { runTodo } from './run-todo.js';
import type { RunTodo } from './run-todo.js';
import type { BranchChanges } from './git.js';
import { copyNumbers, planWarnings } from './plan-versions.js';
import type { Project } from './projects.js';

export interface FeatureCommit {
  readonly sha: string;
  readonly subject: string;
  readonly story?: string;
}

export interface FeatureDetail extends RunParts {
  readonly fid: string;
  readonly title: string;
  readonly branch: string;
  readonly base: string;
  readonly started: string;
  readonly stories: readonly { sid: string; title: string; status: string; commit: string; started: string; finished: string }[];
  readonly commits: readonly FeatureCommit[];
  readonly plan: { readonly version: number; readonly text: string };
  readonly changes: BranchChanges['changes'];
  readonly readOnly: boolean;
  // null unless this worker owns the run and its counts are known.
  readonly contextUsed: { readonly percent: number; readonly tokens: number; readonly window: number } | null;
  readonly gate: GateView;
  readonly questions: readonly Question[];
  readonly warnings: readonly string[];
  // The steps of the story being built; null outside a story.
  readonly todo: RunTodo | null;
  // This Feature's events, oldest first.
  readonly activity: readonly ActivityEvent[];
}

type Stories = FeatureDetail['stories'];

// A missing file is an empty text; a symlink or any other read error is a warning naming the file.
function readText(file: string): Read {
  const read = readFeatureText(file, path.basename(file));
  return read.warning === undefined ? { text: read.text ?? '' } : { text: '', warning: read.warning };
}

interface Read {
  readonly text: string;
  readonly warning?: string;
}

const real = (p: string): string => fs.realpathSync(p);

// The shared git folder of `dir`, as an absolute real path; null when `dir` is not in a repository.
async function commonDirOf(dir: string): Promise<string | null> {
  const run = await runGit(dir, ['rev-parse', '--git-common-dir']);
  const out = run.stdout.trim();
  if (run.code !== 0 || out === '') return null;
  try {
    return real(path.resolve(dir, out));
  } catch {
    return null;
  }
}

// The Feature worktree when it is a worktree of the project's own repository, else the project folder (the refs are shared).
export async function workFolder(projectDir: string, worktree: string): Promise<string> {
  if (worktree === '') return projectDir;
  const dir = path.resolve(projectDir, worktree);
  try {
    if (!fs.statSync(dir).isDirectory()) return projectDir;
  } catch {
    return projectDir;
  }
  const [own, theirs] = await Promise.all([commonDirOf(projectDir), commonDirOf(dir)]);
  return own !== null && own === theirs ? dir : projectDir;
}

function startedOf(dir: string, log: readonly { event: string; ts: string }[]): { readonly started: string; readonly warning?: string } {
  const run = log.find((l) => l.event === 'run-started' && l.ts !== '');
  if (run !== undefined) return { started: run.ts };
  const claim = readText(path.join(dir, 'claim.md'));
  const started = claim.text.match(/^claimed:[ \t]*(\S+)/m)?.[1] ?? '';
  return claim.warning === undefined ? { started } : { started, warning: claim.warning };
}

// A saved sha may be shorter or longer than git's own abbreviation: they match by prefix.
const sameCommit = (a: string, b: string): boolean => a !== '' && b !== '' && (a.startsWith(b) || b.startsWith(a));

async function commitsOf(cwd: string, base: string, branch: string, stories: Stories): Promise<readonly FeatureCommit[]> {
  const usable = base !== '' && branch !== '' && (await isBranchName(cwd, base)) && (await isBranchName(cwd, branch));
  // First parents only: a merge of the base branch adds its merge commit, never the commits it brought in.
  const log = usable
    ? await runGit(cwd, ['log', '--first-parent', '--format=%h%x09%s', '--end-of-options', `${await compareBase(cwd, base, branch)}..refs/heads/${branch}`, '--'])
    : { code: 1, stdout: '' };
  const logged = log.code !== 0 ? [] : log.stdout.split('\n').flatMap((line): FeatureCommit[] => {
    const [sha, ...subject] = line.split('\t');
    if (sha === undefined || sha === '') return [];
    const story = stories.find((s) => sameCommit(s.commit, sha));
    return [{ sha, subject: subject.join('\t'), ...(story === undefined ? {} : { story: story.sid }) }];
  });
  const saved = stories
    .filter((s) => s.commit !== '' && !logged.some((c) => sameCommit(s.commit, c.sha)))
    .map((s): FeatureCommit => ({ sha: s.commit, subject: '', story: s.sid }));
  return [...logged, ...saved];
}

// The stories as the board has them (lib/board-place.ts).
function storiesOf(facts: FeatureFacts | null): Stories {
  return (facts?.state.stories ?? []).map((s) => ({
    sid: s.sid, title: s.title, status: s.status, commit: s.commit ?? '', started: s.started ?? '', finished: s.finished ?? '',
  }));
}

async function changesOf(cwd: string, base: string, branch: string): Promise<BranchChanges> {
  if (branch === '' || base === '') return { changes: null, reason: 'feature-state.md names no feature-branch or base' };
  return branchChanges(cwd, base, branch);
}

export interface Tokens {
  readonly tokens: number;
  readonly window: number;
}

export const percentOf = ({ tokens, window }: Tokens): number => Math.round((tokens / window) * 100);

// What the worker knows of the Feature beyond its files; each is left out where it knows nothing.
export interface DetailOptions {
  readonly workerRuns?: ReadonlySet<string>;
  readonly context?: Tokens | null;
  readonly saved?: RunEntry | undefined;
  readonly signs?: Omit<RunSigns, 'project'>;
  readonly card?: BoardCard | undefined;
  readonly resumes?: boolean;
  readonly atWork?: readonly AtWork[] | null;
}

interface Found {
  readonly facts: FeatureFacts | null;
  readonly proof: Proof | null;
  // The facts put right by the proof.
  readonly right: FeatureFacts | null;
  readonly ownRun: boolean;
  readonly warnings: readonly string[];
}

async function foundOf(project: Project, fid: string, { workerRuns, signs = {} }: DetailOptions): Promise<Found> {
  const { value: facts, warnings } = loadFeature(project.path, project.id, fid);
  const proof = facts === null ? null : await peekProof(project, facts);
  const right = facts === null || proof === null
    ? facts : putRight(facts, proof, hasStarted(facts, { ...signs, project: project.id }, proof));
  return { facts, proof, right, ownRun: workerRuns?.has(`${project.id}/${fid}`) === true, warnings };
}

// What the branch and the plan's files say.
async function workOf(project: Project, fid: string, dir: string, { facts, right }: Found) {
  const header = facts?.state.header ?? {};
  const stories = storiesOf(right);
  const base = header.base ?? '';
  const branch = header['feature-branch'] ?? '';
  const cwd = await workFolder(project.path, header['feature-worktree'] ?? '');
  const numbers = copyNumbers(dir);
  const changes = await changesOf(cwd, base, branch);
  const plan = readText(path.join(dir, 'plan.md'));
  const started = startedOf(dir, facts?.log ?? []);
  const commits = await commitsOf(cwd, base, branch, stories);
  const warnings = [changes.reason, plan.warning, started.warning].filter((why) => why !== undefined);
  return {
    detail: {
      fid, title: header.title ?? '', branch, base, started: started.started, stories, commits,
      plan: { version: numbers[numbers.length - 1] ?? 0, text: plan.text }, changes: changes.changes,
    },
    warnings: [...warnings, ...planWarnings(project.path, fid)],
  };
}

// `fid` must already be checked against the id pattern. 404 when the Feature has no folder.
export async function featureDetail(project: Project, fid: string, options: DetailOptions = {}): Promise<FeatureDetail> {
  const { dir } = checkedFolder(project.path, 'features', fid);
  if (dir === null) throw new HttpError(404, `unknown feature: ${fid}`);
  const found = await foundOf(project, fid, options);
  const { facts, proof, right, ownRun } = found;
  const work = await workOf(project, fid, dir, found);
  const { context = null, saved, signs = {}, card, resumes = false, atWork = null } = options;
  const live = signs.live?.get(`${project.id}/${fid}`);
  return {
    ...work.detail,
    readOnly: right !== null && startedInTerminal(right, workBegun(facts as FeatureFacts, proof), ownRun),
    contextUsed: context !== null && ownRun ? { percent: percentOf(context), tokens: context.tokens, window: context.window } : null,
    gate: gateOf(project, fid, saved),
    questions: questionsOf(project.path, fid).questions.map(({ id, kind, text, options: offered, answer }) =>
      ({ id, kind, text, options: offered, answer })),
    ...runParts({
      projectDir: project.path, facts: right, proof, commits: work.detail.commits, card, saved, signs: { resumes, atWork, live },
    }),
    warnings: [...found.warnings, ...work.warnings],
    todo: runTodo(right?.state.stories ?? [], work.detail.plan.text),
    activity: facts === null ? [] : featureActivity(project.id, facts),
  };
}
