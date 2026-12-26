// What git and the code platform prove about one Feature: the only place that says what is merged.
import { fetchBaseFor } from './base-fetch.js';
import type { AnswerAsked } from './base-fetch.js';
import { askPrs, knownPrs, peekPrs } from './branch-prs.js';
import type { Pr, PrAnswer } from './branch-prs.js';
import type { FeatureFacts } from './board-files.js';
import { isLookupBranch } from './merged-prs.js';
import { announce, keptFor } from './platform-lookup.js';
import type { Project } from './projects.js';
import { fetchCommit, hasOwnFolder, readRefs, tipsOf } from './readers/git-proof.js';
import { planStories } from './readers/plan-stories.js';
import type { Refs } from './readers/git-proof.js';
import type { StoryState } from './readers/feature-state.js';
import { baseOf, featureBranchOf, weigh } from './work-proof.js';
import type { Weighed } from './work-proof.js';

export interface Proof {
  // Every story of the plan, by id: those of plan.md and of feature-state.md together.
  readonly stories: readonly string[];
  // Those on the base branch, those that are not, and those that cannot be told.
  readonly there: readonly string[];
  readonly missing: readonly string[];
  readonly unknown: readonly string[];
  // The number of the open PR, and of the one closed without a merge.
  readonly openPr: number | null;
  readonly closedPr: number | null;
  // Every PR closed without a merge, by number.
  readonly closed?: readonly number[];
  // The last merged PR while what it brought in cannot be told yet, as this clone lacks its last commit.
  readonly unprovenPr?: number;
  // When the last work came in (ms).
  readonly mergedAt: number | null;
  // No other commit of the Feature's branch is missing on the base.
  readonly whole: boolean;
  // A PR is open by the log's word, which counts only where the code platform cannot say.
  readonly byLog: boolean;
  // A PR of the branch was merged into the base.
  readonly mergedPr: boolean;
  // Such a PR brought in work of one of the stories, or that cannot be told.
  readonly broughtByPr: boolean;
  // Why plan.md, which is there, could not be read: a story may be missing from `stories`.
  readonly unread?: string;
  // The code platform has listed every PR since the log last named one.
  readonly answered: boolean;
  readonly branch: string | null;
  // Its branch is checked out in a folder of its own; null when git cannot say.
  readonly started: boolean | null;
  // Each story saved in git, on the branch or the base, with that commit; null when git cannot say.
  readonly saves: ReadonlyMap<string, string> | null;
  // git was read to the end: a story that is not in `saves` has no save.
  readonly allRead: boolean;
}

export type RefsOf = () => Promise<Refs | null>;

// One reading of a project's branches for all who look at it together, made when the first one asks.
export function refsOnce(dir: string): RefsOf {
  let read: Promise<Refs | null> | undefined;
  return () => (read ??= readRefs(dir));
}

// The same for each project: whoever is given one of these shares its readings.
export type Readings = (project: Project) => RefsOf;

export function readingsOnce(): Readings {
  let made: ReadonlyMap<string, RefsOf> = new Map();
  return ({ path }) => {
    const refs = made.get(path) ?? refsOnce(path);
    made = new Map([...made, [path, refs]]);
    return refs;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
// The last `pr-opened` line's time (ms); NaN for one with no readable time, null with no such line.
function loggedAt({ log }: FeatureFacts): number | null {
  const line = [...log].reverse().find((l) => l.event === 'pr-opened');
  return line === undefined ? null : Date.parse(line.ts);
}

// What one look at a Feature goes by.
interface Look {
  readonly project: Project;
  readonly facts: FeatureFacts;
  readonly stories: readonly string[];
  readonly unread: string | undefined;
  readonly refs: Refs | null;
  // The branch to ask the code platform about, or null.
  readonly branch: string | null;
  readonly logged: number | null;
  readonly started: boolean | null;
}

async function lookAt(project: Project, facts: FeatureFacts, refsOf: RefsOf): Promise<Look> {
  const planned = planStories(project.path, facts.fid);
  const stories = [...new Set([...facts.state.stories.map((s) => s.sid), ...planned.ids])];
  const logged = loggedAt(facts);
  const all = await refsOf();
  const started = all === null ? null : await ownFolderOf(project, all, facts);
  const refs = stories.length === 0 ? null : all;
  const branch = featureBranchOf(refs, facts);
  return {
    project, facts, stories, unread: planned.unread, refs, logged, started,
    branch: branch !== null && isLookupBranch(branch) ? branch : null,
  };
}

// The base branch is nobody's own.
function ownFolderOf({ path }: Project, refs: Refs, facts: FeatureFacts): Promise<boolean | null> {
  const branch = featureBranchOf(refs, facts);
  return hasOwnFolder(path, refs, branch === baseOf(facts) ? null : branch, facts.state.header['feature-worktree'] ?? '');
}

// Whether anything but its branch's name says there may be a PR.
function traced({ facts, refs, branch, logged }: Look): boolean {
  return (refs !== null && branch !== null && tipsOf(refs, branch).length > 0) || logged !== null || facts.state.stories.some((s) => Boolean(s.commit));
}

// The branch to ask the code platform about, when it has anything to say: the branch is there, a commit is saved or the
// log names a PR. An approved Feature with none of these is asked too, as its branch may have gone with a squash.
function toAsk(look: Look): string | null {
  const { facts, branch } = look;
  if (branch === null) return null;
  return traced(look) || facts.state.header['plan-approved'] === 'yes' ? branch : null;
}

function highest(prs: readonly Pr[]): Pr | undefined {
  return prs.reduce<Pr | undefined>((best, pr) => (best === undefined || pr.number > best.number ? pr : best), undefined);
}

function proofOf(look: Look, work: Weighed, answer: PrAnswer | undefined): Proof {
  const prs = answer?.prs ?? [];
  const last = highest(prs);
  const { logged, stories, unread } = look;
  const answered = answer?.complete === true && !(logged !== null && logged > answer.asked);
  const allIn = unread === undefined && stories.length > 0 && work.there.length === stories.length && work.whole;
  return {
    stories,
    there: work.there,
    missing: work.missing,
    unknown: work.unknown,
    openPr: highest(prs.filter((pr) => pr.state === 'open'))?.number ?? null,
    closedPr: last?.state === 'closed' ? last.number : null,
    closed: prs.filter((pr) => pr.state === 'closed').map((pr) => pr.number),
    ...(last?.state === 'merged' && work.mergedPr && work.unknown.length > 0 ? { unprovenPr: last.number } : {}),
    mergedAt: work.at,
    whole: work.whole,
    byLog: logged !== null && !answered && !allIn,
    mergedPr: work.mergedPr,
    broughtByPr: work.broughtByPr,
    ...(unread === undefined ? {} : { unread }),
    answered,
    branch: look.branch,
    started: look.started,
    saves: work.saves,
    allRead: work.allRead,
  };
}

const unsaved = (story: StoryState): boolean => story.status !== 'committed' && story.status !== 'skipped';

// The marked story is the running one while it has no save; else the first without one, in a Feature being built.
function withRunning(stories: readonly StoryState[], marked: string | undefined, saves: ReadonlyMap<string, string>): readonly StoryState[] {
  if (marked !== undefined && !saves.has(marked)) return stories;
  const next = stories.find(unsaved);
  if (next?.status !== 'pending') return stories;
  const { step: _step, ...rest } = next;
  return stories.map((s) => (s === next ? ({ ...rest, status: 'running' } as StoryState) : s));
}

// A story with no save, once git was read to the end: it names no commit, and one only marked committed is not.
function unproven(story: StoryState): StoryState {
  const { commit: _commit, ...rest } = story as StoryState & { readonly commit?: string };
  return { ...rest, status: story.status === 'committed' ? 'pending' : story.status } as StoryState;
}

// The story marks put right by the saves, so that the board and the detail read the same: a saved story is committed, as
// that commit, and one only marked committed is not. Where git cannot say, the files stand.
export function putRight(facts: FeatureFacts, { saves, allRead }: Proof, building: boolean): FeatureFacts {
  if (saves === null) return facts;
  const stories = facts.state.stories.map((s): StoryState => {
    const commit = saves.get(s.sid);
    if (commit !== undefined) return { ...s, status: 'committed', commit } as StoryState;
    return allRead ? unproven(s) : s;
  });
  const marked = facts.state.stories.find((s) => s.status === 'running')?.sid;
  const shown = building ? withRunning(stories, marked, saves) : stories;
  return { ...facts, state: { ...facts.state, stories: shown } };
}

export function isMerged(proof: Proof): boolean {
  return proof.unread === undefined && proof.stories.length > 0 && proof.there.length === proof.stories.length && proof.whole && proof.openPr === null && !proof.byLog;
}

// Its last PR is known to be closed without a merge, and nothing since says there is another.
export const isClosed = (proof: Proof): boolean =>
  !isMerged(proof) && proof.openPr === null && !proof.byLog && proof.closedPr !== null;

// The last proof of each Feature, for those who cannot wait for git.
let proven: ReadonlyMap<string, Proof> = new Map();

const keyOf = (project: Project, fid: string): string => `${project.path}\n${fid}`;

export const lastProof = (project: Project, fid: string): Proof | undefined => proven.get(keyOf(project, fid));

function remember(look: Look, proof: Proof): Proof {
  proven = new Map([...proven, [keyOf(look.project, look.facts.fid), proof]]);
  return proof;
}

interface Judged {
  readonly proof: Proof;
  // What this clone is short of: the last commits of merged PRs, and a newer base for an answer that names none.
  readonly lacking: readonly string[];
  readonly stale: AnswerAsked | null;
}

async function judge(look: Look, answer: PrAnswer | undefined): Promise<Judged> {
  const work = await weigh(look.project.path, look.facts, look.refs, look.stories, answer?.prs ?? []);
  const proof = proofOf(look, work, answer);
  const stale = work.untold && look.branch !== null && answer !== undefined ? { branch: look.branch, asked: answer.asked } : null;
  // A commit of a merged PR that this clone lacks matters only while something is not proven without it.
  return { proof, lacking: isMerged(proof) ? [] : work.lacking, stale };
}

const fetchAll = async (dir: string, shas: readonly string[]): Promise<boolean> =>
  (await Promise.all(shas.map((sha) => fetchCommit(dir, sha, keptFor())))).some(Boolean);

// Waits for every lookup and fetch it needs.
export async function proveFeature(project: Project, facts: FeatureFacts): Promise<Proof> {
  let look = await lookAt(project, facts, refsOnce(project.path));
  const asked = toAsk(look);
  const known = look.branch === null ? undefined : knownPrs(project, look.branch);
  const answer = asked === null ? known : await askPrs(project, asked, look.logged ?? undefined);
  let seen = await judge(look, answer);
  if (seen.stale !== null && (await fetchBaseFor(project, baseOf(facts), seen.stale))) {
    // The branches as they are after the fetch.
    look = { ...look, refs: await readRefs(project.path) };
    seen = await judge(look, answer);
  }
  if (seen.lacking.length > 0 && (await fetchAll(project.path, seen.lacking))) seen = await judge(look, answer);
  return remember(look, seen.proof);
}

// A Feature that is merged is not asked about again; one git alone shows as merged is, for a day, as a PR of it may be
// open. A `pr-opened` line newer than the answer has it asked at once.
function due(look: Look, proof: Proof, answer: PrAnswer | undefined): boolean {
  if (look.logged !== null && answer !== undefined && look.logged > answer.asked) return true;
  if (!isMerged(proof)) return true;
  return answer === undefined && !(proof.mergedAt !== null && Date.now() - proof.mergedAt > DAY_MS);
}

// As far as it is known now: the lookups it needs are started and never waited for.
export async function peekProof(project: Project, facts: FeatureFacts, refsOf: RefsOf = refsOnce(project.path)): Promise<Proof> {
  const look = await lookAt(project, facts, refsOf);
  const answer = look.branch === null ? undefined : knownPrs(project, look.branch);
  const { proof, lacking, stale } = await judge(look, answer);
  const ask = toAsk(look);
  if (ask !== null && due(look, proof, answer)) peekPrs(project, ask, look.logged ?? undefined);
  if (stale !== null) void fetchBaseFor(project, baseOf(facts), stale);
  if (lacking.length > 0) void fetchAll(project.path, lacking).then((came) => came && announce(project.id));
  return remember(look, proof);
}
