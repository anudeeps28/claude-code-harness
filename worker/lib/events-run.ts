// The `detail` events of a run at work. New lines in steps.jsonl are told of at most every two seconds, as a busy run
// writes many a second and each event makes the app load the detail again. A commit, and a change of the context
// used, write nothing under tasks/: they are looked for once a second while someone listens.
import fs from 'node:fs';
import path from 'node:path';
import type { Board, BoardCard } from './board-types.js';
import { cardKey, locate } from './events-owed.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import type { FileText } from './feature-file.js';
import { readFeatureState } from './readers/feature-state.js';
import { failedStamp, laterStampOf } from './stamp.js';

export interface FeatureRef {
  readonly project: string;
  readonly fid: string;
}

const EVERY_MS = 2000;
const LOOK_MS = 1000;
// A look is followed by a wait of at least this many times its length.
const SLOW_FACTOR = 10;

interface Sent {
  readonly at: number;
  readonly timer?: NodeJS.Timeout;
}

// Sends the first call of a Feature after `firstMs`, and no two less than two seconds apart; a call made while one is
// waiting is covered by it.
export function createSpacer(send: (feature: FeatureRef) => void, firstMs: number) {
  const features = new Map<string, Sent>();
  return {
    notify(feature: FeatureRef): void {
      const key = cardKey(feature);
      const held = features.get(key);
      if (held?.timer !== undefined) return;
      const wait = Math.max(firstMs, (held?.at ?? 0) + EVERY_MS - Date.now());
      const timer = setTimeout(() => {
        features.set(key, { at: Date.now() });
        send(feature);
      }, wait);
      timer.unref?.();
      features.set(key, { at: held?.at ?? 0, timer });
    },
    clear(): void {
      for (const { timer } of features.values()) clearTimeout(timer);
      features.clear();
    },
  };
}

// The lanes whose branch may still get a commit.
const OPEN: ReadonlySet<BoardCard['lane']> = new Set(['upNext', 'running', 'inPr', 'parked']);

// A file's text, trimmed; null where there is none to read, as `.git` in a project's own folder, which is a folder.
async function textOf(file: string): Promise<string | null> {
  try {
    return (await fs.promises.readFile(file, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EISDIR') failedStamp(file, error);
    return null;
  }
}

// The folder that holds the project's refs, shared by its worktrees: found without starting git.
async function refsFolder(projectDir: string): Promise<string> {
  const dot = path.join(projectDir, '.git');
  const pointer = /^gitdir:\s*(.+)$/m.exec((await textOf(dot)) ?? '')?.[1];
  const gitDir = pointer === undefined ? dot : path.resolve(projectDir, pointer);
  const common = await textOf(path.join(gitDir, 'commondir'));
  return common === null ? gitDir : path.resolve(gitDir, common);
}

interface Branches {
  readonly stamp: string;
  readonly names: readonly string[];
}

// feature-state.md as the board reads it: a regular file only, no link followed, and never waiting on it.
function stateText(projectDir: string, fid: string): FileText {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return { text: null, ...(folder.warning === undefined ? {} : { warning: folder.warning }) };
  return readFeatureText(path.join(folder.dir, 'feature-state.md'), 'feature-state.md');
}

// The Feature's branch and its base, as feature-state.md names them; read again only when the file has changed.
function createBranches() {
  const read = new Map<string, Branches>();
  // What was last warned of a file, so that it is said once until it changes.
  const warned = new Map<string, string>();
  return async (projectDir: string, fid: string): Promise<readonly string[]> => {
    const file = path.join(projectDir, 'tasks', 'features', fid, 'feature-state.md');
    const stamp = await laterStampOf(file);
    const held = read.get(file);
    if (held?.stamp === stamp) return held.names;
    if (stamp === '') return [];
    const { text, warning } = stateText(projectDir, fid);
    if (warning !== undefined) {
      if (warned.get(file) !== warning) console.warn(`events: ${warning}: ${file}`);
      warned.set(file, warning);
      // Not held: permissions can be put right without the stamp changing.
      return [];
    }
    warned.delete(file);
    const { header } = readFeatureState(text ?? '');
    const names = [header['feature-branch'], header['base']].filter((n): n is string => Boolean(n) && !n!.split('/').includes('..'));
    read.set(file, { stamp, names });
    return names;
  };
}

async function refStamps(refs: string, names: readonly string[]): Promise<string> {
  const files = names.flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  const stamps = [...files, 'packed-refs', 'reftable/tables.list'].map((file) => laterStampOf(path.join(refs, file)));
  return (await Promise.all(stamps)).join('|');
}

export interface LookOptions {
  // The percent of the context a run of this worker has used; null when it is not known.
  readonly context: (project: string, fid: string) => number | null;
  // Which sub-agents of its run are at work.
  readonly atWork?: (project: string, fid: string) => string;
  // The board as last built.
  readonly board: () => Board | undefined;
  readonly listening: () => boolean;
  readonly changed: (feature: FeatureRef) => void;
}

// One look at each open card, telling of each Feature that differs from the last; one seen for the first time differs
// from nothing. The cards are looked at one after another, so that a slow disk is asked little at a time. `forget`:
// nothing is compared with what was seen before.
export function createLook({ context, atWork, board, listening, changed }: LookOptions) {
  const branches = createBranches();
  let known: ReadonlyMap<string, string> = new Map();
  return async (forget = false): Promise<void> => {
    if (forget) known = new Map();
    const held = board();
    if (held === undefined || !listening()) return;
    const paths = new Map(held.projects.map((p) => [p.id, p.path]));
    const open = locate(held).map((e) => e.card).filter((card) => OPEN.has(card.lane));
    const folders = new Map<string, string>();
    const seen: (readonly [string, string])[] = [];
    for (const { project, fid } of open) {
      const dir = paths.get(project);
      if (dir === undefined) continue;
      const names = await branches(dir, fid);
      if (names.length > 0 && !folders.has(dir)) folders.set(dir, await refsFolder(dir));
      const refs = names.length === 0 ? '' : await refStamps(folders.get(dir) as string, names);
      const key = cardKey({ project, fid });
      const stamp = `${refs}#${context(project, fid) ?? ''}#${atWork?.(project, fid) ?? ''}`;
      if (known.has(key) && known.get(key) !== stamp) changed({ project, fid });
      seen.push([key, stamp]);
    }
    known = new Map(seen);
  };
}

// How long until the next look: longer after a slow one, so that a slow disk never fills the worker's time.
export const nextWait = (tookMs: number): number => Math.max(LOOK_MS, tookMs * SLOW_FACTOR);

export function startLook(options: LookOptions) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const look = createLook({ ...options, changed: (feature) => void (stopped || options.changed(feature)) });
  // One look at a time.
  let last: Promise<void> = Promise.resolve();
  const safely = (forget = false): Promise<void> => {
    last = last.then(() => look(forget)).catch((error: unknown) =>
      console.warn(`events: the look for commits failed: ${(error as Error).message}`));
    return last;
  };
  const later = (ms: number): void => {
    timer = setTimeout(() => {
      const began = Date.now();
      void safely().then(() => {
        if (!stopped) later(nextWait(Date.now() - began));
      });
    }, ms);
    timer.unref?.();
  };
  later(LOOK_MS);
  return {
    // With the first client's board: what it is greeted with is what later looks compare with.
    seed: (): void => void safely(true),
    stop: (): void => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
