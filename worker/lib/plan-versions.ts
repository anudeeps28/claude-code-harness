// Numbered copies of a Feature's plan.md (plan.v<n>.md), written only after the plan gate was shown.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ID_PATTERN } from './common.js';
import { checkedFolder, readFeatureBytes } from './feature-file.js';
import type { FileBytes } from './feature-file.js';
import { runGit } from './git.js';

export interface SyncResult {
  readonly warnings: readonly string[];
}

const COPY_NAME = /^plan\.v(\d+)\.md$/;
const NONE: SyncResult = { warnings: [] };

// The warnings of each Feature's last sync, for the detail; replaced on every sync.
const lastWarnings = new Map<string, readonly string[]>();
// One sync at a time per Feature.
const queue = new Map<string, Promise<unknown>>();

const keyOf = (projectDir: string, fid: string): string => `${projectDir}\u0000${fid}`;

export function planWarnings(projectDir: string, fid: string): readonly string[] {
  return lastWarnings.get(keyOf(projectDir, fid)) ?? [];
}

// A missing file is null bytes; a symlink or any other read error is a warning naming the file.
function readFile(file: string): FileBytes {
  const read = readFeatureBytes(file, path.basename(file));
  return read.warning === undefined ? read : { bytes: null, warning: `${read.warning}: no plan copy was written` };
}

const refused = (read: FileBytes): SyncResult => ({ warnings: read.warning === undefined ? [] : [read.warning] });

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

// The numbers of the copies in the Feature folder, ascending.
export function copyNumbers(dir: string): readonly number[] {
  try {
    return fs
      .readdirSync(dir)
      .flatMap((name) => {
        const m = name.match(COPY_NAME);
        return m === null ? [] : [Number(m[1])];
      })
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

const gateIn = (read: FileBytes): boolean => /^gate-shown:[ \t]*yes[ \t]*$/m.test(read.bytes?.toString('utf8') ?? '');

// Whether git ignores the path: the only kind of path the worker writes. The exit code of check-ignore is 0 for an
// ignored path, 1 for one git would track, and another one outside a repository.
export async function gitIgnores(projectDir: string, rel: string): Promise<'ignored' | 'tracked' | 'no-repository'> {
  const { code } = await runGit(projectDir, ['check-ignore', '-q', '--', rel]);
  return code === 0 ? 'ignored' : code === 1 ? 'tracked' : 'no-repository';
}

// The folder is checked again just before the write. That narrows the window but does not close it: a swap between
// the re-check and the write is still possible (inherent to path APIs).
function writeCopy(projectDir: string, fid: string, name: string, plan: Buffer): SyncResult {
  const again = checkedFolder(projectDir, 'features', fid);
  if (again.dir === null) return { warnings: [again.warning ?? `tasks/features/${fid} is gone`] };
  try {
    fs.writeFileSync(path.join(again.dir, name), plan, { flag: 'wx' });
  } catch (error) {
    // A copy that is already there is never rewritten.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { warnings: [`${name} cannot be written (${(error as NodeJS.ErrnoException).code ?? 'ERROR'})`] };
  }
  return NONE;
}

async function syncOnce(projectDir: string, fid: string): Promise<SyncResult> {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return folder.warning === undefined ? NONE : { warnings: [folder.warning] };
  const dir = folder.dir;
  const state = readFile(path.join(dir, 'feature-state.md'));
  if (state.warning !== undefined) return refused(state);
  if (!gateIn(state)) return NONE;
  const planRead = readFile(path.join(dir, 'plan.md'));
  if (planRead.warning !== undefined) return refused(planRead);
  const plan = planRead.bytes;
  if (plan === null || plan.length === 0) return NONE;
  const numbers = copyNumbers(dir);
  const newest = numbers[numbers.length - 1] ?? 0;
  const latestRead = newest === 0 ? { bytes: null } : readFile(path.join(dir, `plan.v${newest}.md`));
  if ('warning' in latestRead && latestRead.warning !== undefined) return refused(latestRead);
  const latest = latestRead.bytes;
  if (latest !== null && sha256(latest) === sha256(plan)) return NONE;
  const name = `plan.v${newest + 1}.md`;
  const rel = ['tasks', 'features', fid, name].join('/');
  const ignored = await gitIgnores(projectDir, rel);
  if (ignored === 'no-repository') return { warnings: [`${name} was not written: ${projectDir} is not a git repository`] };
  if (ignored === 'tracked') return { warnings: [`${name} would be tracked by git: add tasks/features/ to .gitignore`] };
  return writeCopy(projectDir, fid, name, plan);
}

export function syncPlanVersions(projectDir: string, fid: string): Promise<SyncResult> {
  if (!ID_PATTERN.test(fid)) return Promise.resolve({ warnings: [`feature id is not valid: ${fid}`] });
  const key = keyOf(projectDir, fid);
  const run = (queue.get(key) ?? Promise.resolve()).then(() => syncOnce(projectDir, fid));
  const settled = run.then(
    (result) => {
      lastWarnings.set(key, result.warnings);
      return result;
    },
    (error: unknown): SyncResult => {
      const warnings = [`plan versions failed: ${(error as Error).message}`];
      lastWarnings.set(key, warnings);
      return { warnings };
    },
  );
  queue.set(key, settled);
  return settled;
}
