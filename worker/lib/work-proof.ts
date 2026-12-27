// Which of a Feature's work is on the base branch, from git's commits and the merged PRs of its branch (lib/proof.ts).
import type { FeatureFacts } from './board-files.js';
import type { Pr } from './prs-file.js';
import { branchStarting, entered, findSha, fullSha, holds, isIn, namedOnBase, offBase, storySaves, tipsOf, usableBase } from './readers/git-proof.js';
import type { Refs, Save } from './readers/git-proof.js';

// Why it cannot be told whether the work is in: no base to compare with, commits git cannot read, a branch name that cannot be used, git that
// failed on a commit the files name, or a merged PR that cannot be confirmed.
export type CannotTell = 'base' | 'log' | 'branch' | 'commit' | 'pr';

export interface Weighed {
  readonly why?: CannotTell;
  readonly there: readonly string[];
  readonly missing: readonly string[];
  readonly unknown: readonly string[];
  readonly whole: boolean;
  readonly mergedPr: boolean;
  readonly broughtByPr: boolean;
  // A merged PR with no known base that git does not show in the base here: a fetch of the base may.
  readonly untold: boolean;
  // The last commits of merged PRs that this clone lacks.
  readonly lacking: readonly string[];
  readonly at: number | null;
  // Each story with a save, and the commit of it; null when git cannot say.
  readonly saves: ReadonlyMap<string, string> | null;
  // The reading was finished: a story that is not in `saves` has no save. False says nothing about those.
  readonly allRead: boolean;
  // Each story with a save on the base, whether or not all its work is in.
  readonly landed: readonly string[];
}

export const baseOf = ({ state }: FeatureFacts): string => state.header['base'] || 'main';

// `feature-branch:` of feature-state.md, else one named `feature/<fid>-…`.
export function featureBranchOf(refs: Refs | null, { fid, state }: FeatureFacts): string | null {
  const named = state.header['feature-branch'] ?? '';
  if (named !== '') return named;
  return refs === null ? null : branchStarting(refs, `feature/${fid}-`);
}

// A merged PR whose last commit this clone has.
interface Head {
  readonly sha: string;
  readonly pr: Pr;
}

interface Evidence {
  readonly dir: string;
  readonly bases: readonly string[];
  readonly baseSaves: readonly Save[];
  // The commits of the branch and of its merged PRs that are not on the base.
  readonly loose: readonly Save[];
  readonly heads: readonly Head[];
  readonly lacking: readonly string[];
  // A merged PR with no known base, which git does not show to have gone into it.
  readonly untold: boolean;
  readonly branchGone: boolean;
  // The name the files give the branch cannot be a branch's, so nothing of it was read.
  readonly branchUnread: boolean;
  // The commits of the Feature's branch.
  readonly tips: readonly string[];
}

async function headsOf(dir: string, refs: Refs, prs: readonly Pr[]): Promise<{ heads: readonly Head[]; lacking: readonly string[] }> {
  const found = await Promise.all(prs.map(async (pr) => ({ pr, sha: await fullSha(dir, pr.headSha, refs) })));
  return {
    heads: found.flatMap(({ pr, sha }) => (sha === null ? [] : [{ pr, sha }])),
    lacking: found.filter((f) => f.sha === null).map((f) => f.pr.headSha),
  };
}

// Whether git shows on the base that the PR went in there, for one whose base nothing says.
async function wentIn(dir: string, refs: Refs, pr: Pr, bases: readonly string[]): Promise<boolean> {
  const sha = await fullSha(dir, pr.headSha, refs);
  if (sha !== null && (await Promise.all(bases.map((tip) => isIn(dir, sha, tip)))).some(Boolean)) return true;
  return namedOnBase(dir, pr.number, pr.mergedAt, bases);
}

async function gather(dir: string, refs: Refs, facts: FeatureFacts, merged: readonly Pr[]): Promise<Evidence | 'base' | 'log'> {
  const base = baseOf(facts);
  const bases = (await usableBase(dir, base)) ? tipsOf(refs, base) : [];
  if (bases.length === 0) return 'base';
  const branch = featureBranchOf(refs, facts);
  const tips = branch === null ? [] : tipsOf(refs, branch);
  // A PR with no known base never counts by itself.
  const counts = await Promise.all(merged.map(async (pr) => pr.base !== null || (await wentIn(dir, refs, pr, bases))));
  const { heads, lacking } = await headsOf(dir, refs, merged.filter((_, i) => counts[i]));
  const untold = counts.includes(false);
  const [baseSaves, loose] = await Promise.all([storySaves(dir, bases), offBase(dir, [...tips, ...heads.map((h) => h.sha)], bases)]);
  if (baseSaves === null || loose === null) return 'log';
  const branchUnread = branch !== null && (await usableBase(dir, branch)) !== true;
  return { dir, bases, baseSaves, loose, heads, lacking, untold, branchGone: tips.length === 0, branchUnread, tips };
}

const anyIn = async (dir: string, sha: string, tips: readonly string[]): Promise<boolean> =>
  (await Promise.all(tips.map((tip) => isIn(dir, sha, tip)))).some(Boolean);

// The merged PRs that hold a commit.
async function holding(evidence: Evidence, sha: string): Promise<readonly Head[]> {
  const held = await Promise.all(evidence.heads.map((head) => isIn(evidence.dir, sha, head.sha)));
  return evidence.heads.filter((_, i) => held[i]);
}

interface Commit {
  readonly sha: string;
  readonly onBase: boolean;
  // When it is not on the base: the merged PRs that hold it.
  readonly in: readonly Head[];
}

async function commitAt(evidence: Evidence, sha: string): Promise<Commit> {
  const onBase = await anyIn(evidence.dir, sha, evidence.bases);
  return { sha, onBase, in: onBase ? [] : await holding(evidence, sha) };
}

// The commit that feature-state.md names for a story, when this clone has it.
async function namedCommit(evidence: Evidence, refs: Refs, facts: FeatureFacts, sid: string): Promise<Commit | null> {
  const named = facts.state.stories.find((s) => s.sid === sid)?.commit;
  if (!named) return null;
  const sha = await fullSha(evidence.dir, named, refs);
  return sha === null ? null : commitAt(evidence, sha);
}

const came = (commit: Commit): boolean => commit.onBase || commit.in.length > 0;

interface Story {
  readonly sid: string;
  readonly there: boolean;
  // Its commits that are on the base, and those a PR brought in.
  readonly commits: readonly Commit[];
  // Every commit of its work that is known.
  readonly seen: readonly Commit[];
  // The commit that saved it, or null.
  readonly save: string | null;
  // git could not say whether the commit feature-state.md names saves it.
  readonly untold?: boolean;
}

// The commit to show for a story's save: the one feature-state.md names when it is among them.
function shownSave(saves: readonly { readonly sha: string }[], named: string): string | null {
  const first = saves[0]?.sha;
  if (first === undefined) return null;
  return named !== '' && saves.some((s) => s.sha.startsWith(named)) ? named : first;
}

// Without a `Story:` line, the commit feature-state.md names saves it once git has it on the branch or the base. Null
// when git could not say.
async function savedByName({ dir, tips, bases, heads }: Evidence, refs: Refs, name: string, commit: Commit | null): Promise<boolean | null> {
  if (name === '') return false;
  if (commit !== null && came(commit)) return true;
  const sha = commit?.sha ?? (await findSha(dir, name, refs));
  if (!sha) return sha === null ? false : null;
  // Asked once more where git could not say the first time.
  const answers = await Promise.all([...tips, ...bases, ...heads.map((h) => h.sha)].map((tip) => holds(dir, sha, tip)));
  if (answers.includes(true)) return true;
  return answers.includes(null) ? null : false;
}

async function storyOf(
  evidence: Evidence, refs: Refs, facts: FeatureFacts, sid: string, loose: readonly (Commit & Save)[],
): Promise<Story> {
  const onBase = evidence.baseSaves.filter((s) => s.stories.includes(sid)).map((s) => ({ sha: s.sha, onBase: true, in: [] }));
  const onBranch = loose.filter((c) => c.stories.includes(sid));
  const saved = [...onBase, ...onBranch];
  const name = facts.state.stories.find((s) => s.sid === sid)?.commit ?? '';
  const save = shownSave([...onBranch, ...onBase], name);
  // With the branch gone, the lines a squash commit carries are the story's proof.
  if (evidence.branchGone && onBase.length > 0) return { sid, there: true, commits: onBase, seen: saved, save };
  // The commit feature-state.md names is stale after a rebase, so it counts only where git shows no save by its line.
  const named = saved.length > 0 ? null : await namedCommit(evidence, refs, facts, sid);
  const commits = named === null ? saved : [named];
  const byName = save === null ? await savedByName(evidence, refs, name, named) : false;
  const there = commits.length > 0 && commits.every(came);
  return { sid, there, commits, seen: commits, save: save ?? (byName === true ? name : null), untold: byName === null };
}

// Whether a merged PR brought in work of a story; also true when that cannot be told: a PR's last commit is lacking, or
// no work is known that is not on the base.
async function broughtByPr(evidence: Evidence, seen: readonly Commit[]): Promise<boolean> {
  if (evidence.untold || evidence.lacking.length > 0 || seen.every((c) => c.onBase)) return true;
  const held = await Promise.all(seen.map(async (c) => (c.onBase ? (await holding(evidence, c.sha)).length > 0 : c.in.length > 0)));
  return held.some(Boolean);
}

// When the last of the work came in: by git for a commit on the base, by the PR for one that it brought.
async function lastIn(evidence: Evidence, base: string, commits: readonly Commit[]): Promise<number | null> {
  const onBase = [...new Set(commits.filter((c) => c.onBase).map((c) => c.sha))];
  const dates = await Promise.all(onBase.map((sha) => entered(evidence.dir, sha, base)));
  const merged = commits.flatMap((c) => c.in.map((head) => Date.parse(head.pr.mergedAt ?? '')));
  const times = [...dates, ...merged].filter((t): t is number => t !== null && !Number.isNaN(t));
  return times.length === 0 ? null : Math.max(...times);
}

const cannotTell = (stories: readonly string[], saves: Weighed['saves']): Weighed => ({
  there: [], missing: [], unknown: stories, whole: false, mergedPr: false, broughtByPr: false, untold: false, lacking: [], at: null, saves,
  allRead: false, landed: [],
});

// With no base to compare against, the saves on the branch still count.
async function branchSaves(dir: string, refs: Refs | null, facts: FeatureFacts): Promise<Weighed['saves']> {
  const branch = refs === null ? null : featureBranchOf(refs, facts);
  const tips = refs === null || branch === null ? [] : tipsOf(refs, branch);
  const found = tips.length === 0 ? null : await storySaves(dir, tips);
  // Newest first, so the last one kept for a story is its newest.
  return found === null ? null : new Map([...found].reverse().flatMap((save) => save.stories.map((sid) => [sid, save.sha] as const)));
}

export async function weigh(dir: string, facts: FeatureFacts, refs: Refs | null, stories: readonly string[], prs: readonly Pr[]): Promise<Weighed> {
  const base = baseOf(facts);
  const merged = prs.filter((pr) => pr.state === 'merged' && (pr.base === null || pr.base === base));
  const evidence = refs === null ? 'base' : await gather(dir, refs, facts, merged);
  const mergedPr = merged.length > 0;
  if (refs === null || typeof evidence === 'string') {
    // With no reading of git at all there is nothing to name.
    const why = refs === null || typeof evidence !== 'string' ? {} : { why: evidence };
    return { ...cannotTell(stories, await branchSaves(dir, refs, facts)), ...why, mergedPr, broughtByPr: mergedPr };
  }
  const loose = await Promise.all(evidence.loose.map(async (save) => ({ ...save, ...(await commitAt(evidence, save.sha)) })));
  const found = await Promise.all(stories.map((sid) => storyOf(evidence, refs, facts, sid, loose)));
  const notThere = found.filter((s) => !s.there).map((s) => s.sid);
  const there = found.filter((s) => s.there).map((s) => s.sid);
  const whole = loose.every(came);
  const all = notThere.length === 0 && whole;
  const sure = evidence.lacking.length === 0 && !evidence.untold;
  const why: CannotTell | undefined = evidence.branchUnread ? 'branch' : found.some((s) => s.untold === true) ? 'commit' : sure ? undefined : 'pr';
  return {
    there,
    missing: sure ? notThere : [],
    unknown: sure ? [] : notThere,
    whole,
    mergedPr,
    ...(why === undefined ? {} : { why }),
    broughtByPr: mergedPr && (await broughtByPr(evidence, found.flatMap((s) => s.seen))),
    untold: evidence.untold,
    lacking: evidence.lacking,
    at: all ? await lastIn(evidence, base, [...found.flatMap((s) => s.commits), ...loose]) : null,
    saves: new Map(found.flatMap((s) => (s.save === null ? [] : [[s.sid, s.save] as const]))),
    allRead: sure && !evidence.branchUnread && found.every((s) => s.untold !== true),
    landed: stories.filter((sid) => evidence.baseSaves.some((save) => save.stories.includes(sid))),
  };
}
