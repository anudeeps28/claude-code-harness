// What git says about a Feature's work: the branches, the commits that name a story, and what holds what. Answers about
// fixed commits are kept by id (git-cache.ts), so that a board asks git once per project while no branch has moved.
import { quietFetch, streamGit } from '../git.js';
import { atMost, branchesAt, git, limited, noted, once } from './git-cache.js';
import { mergedAt } from './git.js';

const SHA = /^[0-9a-f]{4,40}$/;
const FULL_SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const STORY_LINE = /^Story: #([A-Za-z0-9_-]+)[ \t]*\r?$/;
const HEADS = 'refs/heads/';
const ORIGIN = 'refs/remotes/origin/';
const FETCH_TIMEOUT_MS = 30000;
// The fetches of single commits wait in a line of their own, never in that of the readings.
const fromOrigin = atMost(4);
// The code platform makes a merge or squash commit and the PR's time of merge together.
const MERGE_APART_MS = 10 * 60 * 1000;

export interface Refs {
  // What git listed; two equal ones mean that nothing has moved.
  readonly stamp: string;
  // Full ref name -> commit id.
  readonly ids: ReadonlyMap<string, string>;
}

export interface Save {
  readonly sha: string;
  // The ids of its `Story: #<sid>` lines.
  readonly stories: readonly string[];
}

// The local branches and origin's, or null when git cannot say (no repository, no git).
export async function readRefs(dir: string): Promise<Refs | null> {
  const command = ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes/origin'];
  const listed = await git(dir, command);
  noted(dir, command, listed, listed.code !== 0);
  if (listed.code !== 0) return null;
  const ids = listed.stdout.split('\n').flatMap((line): [string, string][] => {
    const [sha, ref] = line.trim().split(' ');
    return sha !== undefined && ref !== undefined && FULL_SHA.test(sha) ? [[ref, sha]] : [];
  });
  branchesAt(dir, ids.map(([, sha]) => sha));
  return { stamp: listed.stdout, ids: new Map(ids) };
}

// The commits of the branch `name`, here and as origin has it.
export function tipsOf(refs: Refs, name: string): readonly string[] {
  return [...new Set([refs.ids.get(`${HEADS}${name}`), refs.ids.get(`${ORIGIN}${name}`)].filter((sha) => sha !== undefined))];
}

// The first branch, here or on origin, whose name starts with `prefix`.
export function branchStarting(refs: Refs, prefix: string): string | null {
  const names = [...refs.ids.keys()].map((ref) => (ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref.slice(ORIGIN.length)));
  return names.sort().find((name) => name.startsWith(prefix)) ?? null;
}

// Whether `base` can be a branch's name; null when git could not say, which is asked again. The answer is the name's
// own, the same in every project. git says 1 for a bad name and another code when it could not look.
export async function usableBase(dir: string, base: string): Promise<boolean | null> {
  if (base === 'HEAD' || base.startsWith('-') || base.includes('@{')) return false;
  const answer = await once({ dir: '', key: ['base', base], of: [] }, async () => {
    const { code } = await git(dir, ['check-ref-format', `refs/heads/${base}`]);
    return code === 0 ? 'yes' : code === 1 ? 'no' : null;
  });
  return answer === null ? null : answer === 'yes';
}

// The commits of `git log <args>`, each with the ids of its story lines; nothing else of a message is held.
async function readSaves(dir: string, args: readonly string[]): Promise<readonly Save[] | null> {
  const found: { sha: string; stories: string[] }[] = [];
  const take = (piece: string, starts: boolean): void => {
    if (starts) {
      if (FULL_SHA.test(piece)) found.push({ sha: piece, stories: [] });
      return;
    }
    const story = STORY_LINE.exec(piece)?.[1];
    if (story !== undefined) found[found.length - 1]?.stories.push(story);
  };
  const command = ['log', '--no-show-signature', '-z', '--format=%H%n%B', ...args, '--'];
  const run = await limited(() => streamGit(dir, command, take));
  noted(dir, command, run, run.code !== 0);
  return run.code === 0 ? found : null;
}

// `git log <args>` for the commits `of`; the ids in them are full ones git or a check gave.
function log(dir: string, args: readonly string[], of: readonly string[]): Promise<readonly Save[] | null> {
  return once({ dir, key: ['log', ...args], of }, () => readSaves(dir, args));
}

// The commits on the base that name a story.
export const storySaves = (dir: string, bases: readonly string[]): Promise<readonly Save[] | null> =>
  log(dir, ['--grep=^Story: #', ...bases], bases);

// The commits of `tips` that are not on the base, merges left out.
export const offBase = async (dir: string, tips: readonly string[], bases: readonly string[]): Promise<readonly Save[] | null> =>
  tips.length === 0 ? [] : log(dir, ['--no-merges', ...[...new Set(tips)].sort(), '--not', ...bases], [...tips, ...bases]);

// When the commits on the base were made that say the PR went in there, as GitHub and Azure Repos write it for a merge
// or a squash: their times in seconds, or null when git cannot say.
function namingTimes(dir: string, number: number, bases: readonly string[]): Promise<string | null> {
  const said = new RegExp(`^Merge pull request #${number} from |\\(#${number}\\)$|^Merged PR ${number}:`);
  return once({ dir, key: ['pr', String(number), ...bases], of: bases }, async () => {
    const command = ['log', '--no-show-signature', '--fixed-strings', `--grep=#${number}`, `--grep=Merged PR ${number}:`, '--format=%ct%x09%s', ...bases, '--'];
    const run = await git(dir, command);
    noted(dir, command, run, run.code !== 0);
    if (run.code !== 0) return null;
    const lines = run.stdout.split('\n').map((line) => line.replace(/\r$/, '').split('\t'));
    return lines.flatMap(([at, ...subject]) => (said.test(subject.join('\t')) ? [at] : [])).join(' ');
  });
}

// Whether such a commit was made when the PR was merged: the same number in an older or a later subject, of another
// tracker or an imported history, says nothing. A time of merge that cannot be read proves nothing.
export async function namedOnBase(dir: string, number: number, mergedAt: string | null, bases: readonly string[]): Promise<boolean> {
  const merged = Date.parse(mergedAt ?? '');
  if (Number.isNaN(merged)) return false;
  const times = (await namingTimes(dir, number, bases))?.split(' ').filter(Boolean) ?? [];
  return times.some((at) => Math.abs(Number(at) * 1000 - merged) <= MERGE_APART_MS);
}

// `<dir>\n<sha>` -> the refs at which this clone did not have it.
const absent = new Map<string, string>();

// The full id of a commit this clone has, or null.
export async function fullSha(dir: string, sha: string, refs: Refs): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  const key = `${dir}\n${sha}`;
  if (absent.get(key) === refs.stamp) return null;
  const found = await once({ dir, key: ['sha', sha], of: [] }, async () => {
    const run = await git(dir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    return run.code === 0 ? run.stdout.trim() : null;
  });
  if (found === null) absent.set(key, refs.stamp);
  return found;
}

// Whether the history of `tip` holds `sha`; both are full ids.
export async function isIn(dir: string, sha: string, tip: string): Promise<boolean> {
  const answer = await once({ dir, key: ['in', sha, tip], of: [sha, tip] }, async () => {
    const command = ['merge-base', '--is-ancestor', sha, tip];
    const run = await git(dir, command);
    noted(dir, command, run, run.code !== 0 && run.code !== 1);
    return run.code === 0 ? 'yes' : run.code === 1 ? 'no' : null;
  });
  return answer === 'yes';
}

// When `sha` reached the base (ms), or null when git gives no date.
export function entered(dir: string, sha: string, base: string): Promise<number | null> {
  // mergedAt runs its git programs one after another, so it takes one turn.
  return once({ dir, key: ['entered', sha, base], of: [sha] }, () => limited(async () => (await mergedAt(dir, sha, base))?.at ?? null));
}

const fetches = new Map<string, { readonly at: number; readonly done: Promise<boolean> }>();

// Fetches one commit by its id from origin and moves no branch. It is tried again only after `retryMs`. True when the
// commit came.
export function fetchCommit(dir: string, sha: string, retryMs: number): Promise<boolean> {
  if (!FULL_SHA.test(sha)) return Promise.resolve(false);
  const key = `${dir}\n${sha}`;
  const before = fetches.get(key);
  if (before !== undefined && Date.now() - before.at < retryMs) return before.done;
  const done = fromOrigin(() => quietFetch(dir, sha, { timeoutMs: FETCH_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: '0' } })).then((run) => {
    if (run.code === 0) absent.delete(key);
    else console.warn(`git: commit ${sha.slice(0, 12)} could not be fetched: ${(run.stderr ?? '').trim()}`);
    return run.code === 0;
  });
  fetches.set(key, { at: Date.now(), done });
  return done;
}
