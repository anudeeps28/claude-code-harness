// Which of a Feature's work is on the base branch, from git's commits and the merged PRs of its branch (lib/proof.ts).
import type { FeatureFacts } from './board-files.js';
import type { Pr } from './prs-file.js';
import { branchStarting, entered, fullSha, isIn, namedOnBase, offBase, storySaves, tipsOf, usableBase } from './readers/git-proof.js';
import type { Refs, Save } from './readers/git-proof.js';

export interface Weighed {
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

async function gather(dir: string, refs: Refs, facts: FeatureFacts, merged: readonly Pr[]): Promise<Evidence | null> {
  const base = baseOf(facts);
  const bases = (await usableBase(dir, base)) ? tipsOf(refs, base) : [];
  if (bases.length === 0) return null;
  const branch = featureBranchOf(refs, facts);
  const tips = branch === null ? [] : tipsOf(refs, branch);
  // A PR with no known base never counts by itself.
  const counts = await Promise.all(merged.map(async (pr) => pr.base !== null || (await wentIn(dir, refs, pr, bases))));
  const { heads, lacking } = await headsOf(dir, refs, merged.filter((_, i) => counts[i]));
  const untold = counts.includes(false);
  const [baseSaves, loose] = await Promise.all([storySaves(dir, bases), offBase(dir, [...tips, ...heads.map((h) => h.sha)], bases)]);
  if (baseSaves === null || loose === null) return null;
  return { dir, bases, baseSaves, loose, heads, lacking, untold, branchGone: tips.length === 0 };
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
}

async function storyOf(evidence: Evidence, refs: Refs, facts: FeatureFacts, sid: string, loose: readonly (Commit & Save)[]): Promise<Story> {
  const onBase = evidence.baseSaves.filter((s) => s.stories.includes(sid)).map((s) => ({ sha: s.sha, onBase: true, in: [] }));
  const saved = [...onBase, ...loose.filter((c) => c.stories.includes(sid))];
  // With the branch gone, the lines a squash commit carries are the story's proof.
  if (evidence.branchGone && onBase.length > 0) return { sid, there: true, commits: onBase, seen: saved };
  // The commit feature-state.md names is stale after a rebase, so it counts only where git shows no save by its line.
  const named = saved.length > 0 ? null : await namedCommit(evidence, refs, facts, sid);
  const commits = named === null ? saved : [named];
  return { sid, there: commits.length > 0 && commits.every(came), commits, seen: commits };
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

const cannotTell = (stories: readonly string[]): Weighed =>
  ({ there: [], missing: [], unknown: stories, whole: false, mergedPr: false, broughtByPr: false, untold: false, lacking: [], at: null });

export async function weigh(dir: string, facts: FeatureFacts, refs: Refs | null, stories: readonly string[], prs: readonly Pr[]): Promise<Weighed> {
  const base = baseOf(facts);
  const merged = prs.filter((pr) => pr.state === 'merged' && (pr.base === null || pr.base === base));
  const evidence = refs === null ? null : await gather(dir, refs, facts, merged);
  const mergedPr = merged.length > 0;
  if (refs === null || evidence === null) return { ...cannotTell(stories), mergedPr, broughtByPr: mergedPr };
  const loose = await Promise.all(evidence.loose.map(async (save) => ({ ...save, ...(await commitAt(evidence, save.sha)) })));
  const found = await Promise.all(stories.map((sid) => storyOf(evidence, refs, facts, sid, loose)));
  const notThere = found.filter((s) => !s.there).map((s) => s.sid);
  const there = found.filter((s) => s.there).map((s) => s.sid);
  const whole = loose.every(came);
  const all = notThere.length === 0 && whole;
  const sure = evidence.lacking.length === 0 && !evidence.untold;
  return {
    there,
    missing: sure ? notThere : [],
    unknown: sure ? [] : notThere,
    whole,
    mergedPr,
    broughtByPr: mergedPr && (await broughtByPr(evidence, found.flatMap((s) => s.seen))),
    untold: evidence.untold,
    lacking: evidence.lacking,
    at: all ? await lastIn(evidence, base, [...found.flatMap((s) => s.commits), ...loose]) : null,
  };
}
