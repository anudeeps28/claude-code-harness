// What git and the code platform prove about one Feature: the only place that says what is merged.
import { currentLog, prNumberOf } from './readers/progress-log.js';
import { fetchBaseFor } from './base-fetch.js';
import type { AnswerAsked } from './base-fetch.js';
import { askPrs, knownPrs, notAsked, peekPrs } from './branch-prs.js';
import type { Pr, PrAnswer } from './branch-prs.js';
import type { FeatureFacts } from './board-files.js';
import { answerFor, yesHolds } from './finished-file.js';
import { isLookupBranch } from './merged-prs.js';
import { announce, keptFor } from './platform-lookup.js';
import type { Project } from './projects.js';
import { fetchCommit, hasOwnFolder, readRefs, tipsOf } from './readers/git-proof.js';
import { planStories } from './readers/plan-stories.js';
import type { Refs } from './readers/git-proof.js';
import type { StoryState } from './readers/feature-state.js';
import { baseOf, featureBranchOf, weigh } from './work-proof.js';
import type { CannotTell, Weighed } from './work-proof.js';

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
  // A merged PR's last commit is not in this clone.
  readonly lacking?: boolean;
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
  // What kept git or the code platform from telling.
  readonly why?: CannotTell;
  // How many `pr-opened` lines the log has, and whether the code platform's list of PRs was known.
  readonly prLines?: number;
  readonly prListed?: boolean;
  // Each story with a save on the base, whether or not all its work is in.
  readonly landed?: readonly string[];
  // The last commit of the Feature's branch, here and on origin, and the highest number of a PR of it that is known.
  readonly tips?: readonly string[];
  readonly lastPr?: number;
  // The person's Yes to "Is it finished?", while it holds (lib/finished-file.ts).
  readonly yes?: { readonly at: number; readonly without: number };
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
// The log's lines that say a PR was opened: one for each PR, the newest of each, as a PR is logged again after a later
// push to it.
export function prLinesOf({ log }: FeatureFacts) {
  const lines = log.filter((l) => l.event === 'pr-opened');
  const numbers = lines.map((l) => prNumberOf(l.detail));
  return lines.filter((_, at) => numbers[at] === undefined || numbers.lastIndexOf(numbers[at]) === at);
}

// The last `pr-opened` line's time (ms); NaN for one with no readable time, null with no such line.
function loggedAt(facts: FeatureFacts): number | null {
  const line = prLinesOf(facts).at(-1);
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
  readonly tips: readonly string[];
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
    tips: all === null || branch === null || branch === baseOf(facts) ? [] : tipsOf(all, branch),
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
    ...(work.lacking.length > 0 ? { lacking: true } : {}),
    mergedAt: work.at,
    whole: work.whole,
    byLog: currentLog(look.facts).some((l) => l.event === 'pr-opened') && !answered && !allIn,
    prLines: prLinesOf(look.facts).length,
    prListed: answer !== undefined && look.branch !== null && !notAsked(look.project, look.branch),
    ...(work.why === undefined ? {} : { why: work.why }),
    mergedPr: work.mergedPr,
    broughtByPr: work.broughtByPr,
    ...(unread === undefined ? {} : { unread }),
    answered,
    branch: look.branch,
    started: look.started,
    saves: work.saves,
    allRead: work.allRead,
    landed: work.landed,
    tips: look.tips,
    lastPr: highest(prs)?.number ?? 0,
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

// All its work is on the base branch, whatever the person says of it.
export function isAllIn(proof: Proof): boolean {
  return proof.unread === undefined && proof.stories.length > 0 && proof.there.length === proof.stories.length && proof.whole && proof.openPr === null && !proof.byLog;
}

// Merged: all its work is in, or the person said that it is finished without the rest.
export const isMerged = (proof: Proof): boolean => proof.yes !== undefined || isAllIn(proof);

// Its last PR is known to be closed without a merge, and nothing since says there is another.
export const isClosed = (proof: Proof): boolean =>
  !isMerged(proof) && proof.openPr === null && !proof.byLog && proof.closedPr !== null;

// The last proof of each Feature, for those who cannot wait for git.
let proven: ReadonlyMap<string, Proof> = new Map();

const keyOf = (project: Project, fid: string): string => `${project.path}\n${fid}`;

// With the person's Yes where it holds, read each time, so that a click counts at once.
function withYes(project: Project, fid: string, proof: Proof): Proof {
  const answer = answerFor(project.path, fid);
  if (answer === undefined || !yesHolds(answer, proof)) return proof;
  return { ...proof, yes: { at: answer.at, without: (answer.without ?? answer.leftOut).length } };
}

export function lastProof(project: Project, fid: string): Proof | undefined {
  const proof = proven.get(keyOf(project, fid));
  return proof === undefined ? undefined : withYes(project, fid, proof);
}

// The last proof of each Feature that had all its work in.
let allIn: ReadonlyMap<string, Proof> = new Map();

const same = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => String(a) === String(b);

// While git cannot read the history, a Feature known to be merged stays so: as long as its branch, its stories and its
// PRs are as they were then. The board and the slots go by it; whether a blocker is finished is always proven anew
// (proveFeature).
function lastGood(look: Look, proof: Proof): Proof {
  const before = allIn.get(keyOf(look.project, look.facts.fid));
  const stands = proof.why === 'log' && before !== undefined && proof.openPr === null && before.prLines === proof.prLines &&
    same(before.tips, proof.tips) && same(before.stories, proof.stories);
  return stands ? before : proof;
}

function remember(look: Look, proof: Proof): Proof {
  const key = keyOf(look.project, look.facts.fid);
  proven = new Map([...proven, [key, proof]]);
  if (isAllIn(proof)) allIn = new Map([...allIn, [key, proof]]);
  return withYes(look.project, look.facts.fid, proof);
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
  return { proof, lacking: isAllIn(proof) ? [] : work.lacking, stale };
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
  if (!isAllIn(proof)) return true;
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
  return remember(look, lastGood(look, proof));
}
