// What git says about a Feature's work: the branches, the commits that name a story, and what holds what. Answers about
// fixed commits are kept by id (git-cache.ts), so that a board asks git once per project while no branch has moved.
import fs from 'node:fs';
import path from 'node:path';
import { quietFetch, streamGit } from '../git.js';
import { atMost, branchesAt, failedNow, git, HISTORY_FAILED_MS, HISTORY_TIMEOUT_MS, limited, noted, once } from './git-cache.js';
import { arrivalsAt } from './git-history.js';

const SHA = /^[0-9a-f]{4,40}$/;
const FULL_SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
// A whole id: it may hold a "." but never ends in one.
const STORY_LINE = /^Story: #([A-Za-z0-9_.-]*[A-Za-z0-9_-])[ \t]*\r?$/;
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
  // Full name of a branch that is checked out -> its folder, which may be gone from disk.
  readonly folders: ReadonlyMap<string, string>;
  // Every folder git lists for the project, also one that shows no branch; asked for once, and only when needed.
  readonly worktrees: () => Promise<readonly string[] | null>;
}

export interface Save {
  readonly sha: string;
  // The ids of its `Story: #<sid>` lines.
  readonly stories: readonly string[];
}

const REF_DIRS = ['refs/heads', 'refs/remotes/origin'];
const WITH_FOLDERS = ['for-each-ref', '--format=%(objectname) %(refname)%09%(worktreepath)', ...REF_DIRS];
const WITHOUT_FOLDERS = ['for-each-ref', '--format=%(objectname) %(refname)', ...REF_DIRS];

// Set once this git has refused `%(worktreepath)`, which it knows from 2.23 on: it is not asked for it again.
let lacksWorktreePath = false;

interface Listed {
  readonly stamp: string;
  readonly rows: ReadonlyArray<{ readonly sha: string; readonly ref: string; readonly folder: string }>;
}

async function forEachRef(dir: string, command: readonly string[]): Promise<Listed | null> {
  // git speaks English here, so that its refusal of the field can be told from any other failure.
  const listed = await git(dir, command, { env: { LC_ALL: 'C' } });
  if (command === WITH_FOLDERS && listed.code !== 0 && (listed.stderr ?? '').includes('unknown field name')) {
    lacksWorktreePath = true;
    return null;
  }
  noted(dir, command, listed, listed.code !== 0);
  if (listed.code !== 0) return null;
  const rows = listed.stdout.split('\n').flatMap((line) => {
    const [named = '', folder = ''] = line.replace(/\r$/, '').split('\t');
    const [sha, ref] = named.trim().split(' ');
    return sha !== undefined && ref !== undefined && FULL_SHA.test(sha) ? [{ sha, ref, folder }] : [];
  });
  return { stamp: listed.stdout, rows };
}

interface Worktree {
  readonly folder: string;
  // The full name of the branch checked out there, or ''.
  readonly ref: string;
}

async function listWorktrees(dir: string): Promise<readonly Worktree[] | null> {
  const command = ['worktree', 'list', '--porcelain'];
  const run = await git(dir, command);
  noted(dir, command, run, run.code !== 0);
  if (run.code !== 0) return null;
  const valueOf = (lines: readonly string[], key: string): string =>
    lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1) ?? '';
  return run.stdout.replace(/\r/g, '').split('\n\n').flatMap((block) => {
    const lines = block.split('\n');
    const folder = valueOf(lines, 'worktree');
    return folder === '' ? [] : [{ folder, ref: valueOf(lines, 'branch') }];
  });
}

// The refs with their folders, taken from the list of worktrees where git cannot name them with the refs.
async function listRefs(dir: string): Promise<Listed | null> {
  if (!lacksWorktreePath) {
    const listed = await forEachRef(dir, WITH_FOLDERS);
    if (!lacksWorktreePath) return listed;
  }
  const [listed, worktrees] = await Promise.all([forEachRef(dir, WITHOUT_FOLDERS), listWorktrees(dir)]);
  if (listed === null || worktrees === null) return null;
  const folders = new Map(worktrees.map(({ ref, folder }) => [ref, folder]));
  const rows = listed.rows.map((row) => ({ ...row, folder: folders.get(row.ref) ?? '' }));
  return { stamp: rows.map((row) => `${row.sha} ${row.ref}\t${row.folder}`).join('\n'), rows };
}

// The local branches and origin's, or null when git cannot say (no repository, no git).
export async function readRefs(dir: string): Promise<Refs | null> {
  const listed = await listRefs(dir);
  if (listed === null) return null;
  branchesAt(dir, listed.rows.map(({ sha }) => sha));
  let worktrees: Promise<readonly string[] | null> | undefined;
  return {
    stamp: listed.stamp,
    ids: new Map(listed.rows.map(({ ref, sha }) => [ref, sha])),
    folders: new Map(listed.rows.flatMap(({ ref, folder }) => (folder === '' ? [] : [[ref, folder] as const]))),
    worktrees: () => (worktrees ??= listWorktrees(dir).then((found) => found?.map(({ folder }) => folder) ?? null)),
  };
}

// The folders that could not be looked at, so that each is said once.
const unreadFolders = new Set<string>();

// The one spelling of a folder that is on disk: git prints a path with "/" and with its links followed. Null when there
// is no such folder; undefined when that cannot be told.
function folderOnDisk(folder: string): string | null | undefined {
  try {
    const real = fs.realpathSync.native(folder);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    if (!unreadFolders.has(folder)) console.warn(`git: the folder ${folder} could not be looked at: ${message}`);
    unreadFolders.add(folder);
    return undefined;
  }
}

// Whether the branch is checked out in a folder that is still on disk, or `named` (the state file's Feature worktree,
// which shows no branch during a rebase) is such a folder of the project. Null when that cannot be told.
export async function hasOwnFolder(dir: string, refs: Refs, branch: string | null, named: string): Promise<boolean | null> {
  const checkedOut = branch === null ? undefined : refs.folders.get(`${HEADS}${branch}`);
  const own = checkedOut === undefined ? null : folderOnDisk(checkedOut);
  if (typeof own === 'string') return true;
  const none = own === undefined ? null : false;
  const wanted = named === '' ? null : folderOnDisk(path.resolve(dir, named));
  if (typeof wanted !== 'string') return wanted === undefined ? null : none;
  const listed = await refs.worktrees();
  if (listed === null) return null;
  return listed.some((folder) => folderOnDisk(folder) === wanted) ? true : none;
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
  const run = await limited(() => streamGit(dir, command, take, { timeoutMs: HISTORY_TIMEOUT_MS }));
  noted(dir, command, run, run.code !== 0);
  return run.code === 0 ? found : null;
}

// `git log <args>` for the commits `of`, `tips` of them branch tips; the ids in them are full ones git or a check gave.
function log(dir: string, args: readonly string[], of: readonly string[], tips: readonly string[]): Promise<readonly Save[] | null> {
  return once({ dir, key: ['log', ...args], of, tips, failedForMs: HISTORY_FAILED_MS }, () => readSaves(dir, args));
}

// The commits on the base that name a story.
export const storySaves = (dir: string, bases: readonly string[]): Promise<readonly Save[] | null> =>
  log(dir, ['--grep=^Story: #', ...bases], bases, bases);

export const historyWarnings = (dir: string, projectId: string): readonly string[] =>
  failedNow(dir, 'log') ? [`${projectId}: git took too long or failed while reading the history, so some Features may not show where they are`] : [];

// The commits of `tips` that are not on the base, merges left out.
export const offBase = async (dir: string, tips: readonly string[], bases: readonly string[]): Promise<readonly Save[] | null> =>
  tips.length === 0 || (await allIn(dir, tips, bases))
    ? []
    : log(dir, ['--no-merges', ...[...new Set(tips)].sort(), '--not', ...bases], [...tips, ...bases], bases);

// When the commits on the base were made that say the PR went in there, as GitHub and Azure Repos write it for a merge
// or a squash: their times in seconds, or null when git cannot say.
function namingTimes(dir: string, number: number, bases: readonly string[]): Promise<string | null> {
  const said = new RegExp(`^Merge pull request #${number} from |\\(#${number}\\)$|^Merged PR ${number}:`);
  return once({ dir, key: ['pr', String(number), ...bases], of: bases, tips: bases }, async () => {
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
// The same keys, for those git could not look for the last time it was asked.
const unanswered = new Set<string>();

// The full id of a commit this clone has; null when it has none, undefined when git could not say.
export async function findSha(dir: string, sha: string, refs: Refs): Promise<string | null | undefined> {
  if (!SHA.test(sha)) return null;
  const key = `${dir}\n${sha}`;
  if (absent.get(key) === refs.stamp) return null;
  const found = await once({ dir, key: ['sha', sha], of: [] }, async () => {
    const run = await git(dir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    // git says 1 for a commit it does not have, and another code when it could not look.
    if (run.code === 0 || run.code === 1) unanswered.delete(key);
    else unanswered.add(key);
    return run.code === 0 ? run.stdout.trim() : null;
  });
  if (found !== null) return found;
  if (unanswered.has(key)) return undefined;
  absent.set(key, refs.stamp);
  return null;
}

// The full id of a commit this clone has, or null.
export const fullSha = async (dir: string, sha: string, refs: Refs): Promise<string | null> =>
  (await findSha(dir, sha, refs)) ?? null;

// Whether the history of `tip` holds `sha`; both are full ids. Null when git could not say.
export async function holds(dir: string, sha: string, tip: string): Promise<boolean | null> {
  const answer = await once({ dir, key: ['in', sha, tip], of: [sha, tip] }, async () => {
    const command = ['merge-base', '--is-ancestor', sha, tip];
    const run = await git(dir, command);
    noted(dir, command, run, run.code !== 0 && run.code !== 1);
    return run.code === 0 ? 'yes' : run.code === 1 ? 'no' : null;
  });
  return answer === null ? null : answer === 'yes';
}

export const isIn = async (dir: string, sha: string, tip: string): Promise<boolean> => (await holds(dir, sha, tip)) === true;

// When `sha` reached the base (ms), or null when git gives no date.
// The first of `bases`, full ids, that holds it decides.
export async function entered(dir: string, sha: string, bases: readonly string[]): Promise<number | null> {
  for (const tip of bases) {
    const found = await arrivalsAt(dir, tip);
    if (found?.has(sha) === true) return found.get(sha) ?? null;
  }
  return null;
}

// Whether each of `tips` is in the history of one of `bases`, so that none of their commits is off the base.
async function allIn(dir: string, tips: readonly string[], bases: readonly string[]): Promise<boolean> {
  const histories = await Promise.all(bases.map((tip) => arrivalsAt(dir, tip)));
  return tips.every((sha) => histories.some((found) => found?.has(sha) === true));
}

const fetches = new Map<string, { readonly at: number; readonly done: Promise<boolean> }>();

// Fetches one commit by its id from origin and moves no branch. It is tried again only after `retryMs`. True when the
// commit came.
export function fetchCommit(dir: string, sha: string, retryMs: number): Promise<boolean> {
  if (!FULL_SHA.test(sha)) return Promise.resolve(false);
  const key = `${dir}\n${sha}`;
  const before = fetches.get(key);
  if (before !== undefined && Date.now() - before.at < retryMs) return before.done;
  const done = fromOrigin(() => quietFetch(dir, sha, FETCH_TIMEOUT_MS)).then((run) => {
    if (run.code === 0) absent.delete(key);
    else console.warn(`git: commit ${sha.slice(0, 12)} could not be fetched: ${(run.stderr ?? '').trim()}`);
    return run.code === 0;
  });
  fetches.set(key, { at: Date.now(), done });
  return done;
}
