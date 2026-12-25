// At start: the step, proof and side-chat files older than `historyDays` go, for Features that are merged and idle.
// Nothing else is ever deleted, and no link is followed or removed.
import fs from 'node:fs';
import path from 'node:path';
import { lastActivity, place, STALE_AFTER } from './board-classify.js';
import { featureFolders, loadFeature } from './board-files.js';
import { checkedFolder } from './feature-file.js';
import { askMerged, isLookupBranch } from './merged-prs.js';
import type { Project } from './projects.js';

export interface Cleanup {
  readonly projects: readonly Project[];
  readonly days: number | 'forever';
  // Whether a worker has a run of this Feature.
  readonly active: (project: string, fid: string) => boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_FILES = ['steps.jsonl', 'side-chat.jsonl'];
const PROOF_DIR = 'evidence';

const statOf = (file: string): fs.Stats | undefined => fs.lstatSync(file, { throwIfNoEntry: false });

// The times of everything in a folder that is not a folder itself; links are looked at, never entered.
function timesIn(dir: string): readonly number[] {
  return fs.readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    const info = fs.lstatSync(file);
    return info.isDirectory() ? timesIn(file) : [info.mtimeMs];
  });
}

// The history in a Feature folder that was last written before `limit`. Proof is old only as a whole.
function oldHistory(dir: string, limit: number): readonly string[] {
  const files = HISTORY_FILES.map((name) => path.join(dir, name)).filter((file) => {
    const info = statOf(file);
    return info?.isFile() === true && info.mtimeMs < limit;
  });
  const proof = path.join(dir, PROOF_DIR);
  const info = statOf(proof);
  if (info?.isDirectory() !== true) return files;
  const times = timesIn(proof);
  const newest = times.length === 0 ? info.mtimeMs : times.reduce((a, b) => Math.max(a, b));
  return newest < limit ? [...files, proof] : files;
}

// A link, and each folder that still holds one, stays.
function remove(file: string): void {
  const info = statOf(file);
  if (info === undefined || info.isSymbolicLink()) return;
  if (!info.isDirectory()) return fs.unlinkSync(file);
  for (const name of fs.readdirSync(file)) remove(path.join(file, name));
  if (fs.readdirSync(file).length === 0) fs.rmdirSync(file);
}

// Merged by the board's own reckoning, with every file readable and no sign of a run. Anything unsure is kept.
async function isFinished(project: Project, fid: string, active: Cleanup['active']): Promise<boolean> {
  const loaded = loadFeature(project.path, project.id, fid);
  if (loaded.value === null || loaded.warnings.length > 0) return false;
  // A Feature without a PR is never taken for finished, also when its commits are in the base.
  if (!loaded.value.log.some((line) => line.event === 'pr-opened')) return false;
  const context = { project: project.id, dir: project.path, now: Date.now() };
  const placedNow = () => place(loaded.value!, context);
  let { column } = await placedNow();
  // Nothing may have been looked up yet: asked and waited for here. Only a "merged" answer changes the column.
  const branch = loaded.value.state.header['feature-branch'] ?? '';
  if (column === 'inPr' && isLookupBranch(branch)) {
    await askMerged(project, branch);
    ({ column } = await placedNow());
  }
  if (column !== 'merged' && column !== 'completed') return false;
  // Asked last: nothing is awaited between this answer and the deletion.
  const activity = lastActivity(loaded.value);
  return !active(project.id, fid) && (activity === null || Date.now() - activity >= STALE_AFTER);
}

async function cleanFeature(project: Project, fid: string, limit: number, active: Cleanup['active']): Promise<void> {
  const dir = checkedFolder(project.path, 'features', fid).dir;
  if (dir === null || oldHistory(dir, limit).length === 0) return;
  if (!(await isFinished(project, fid, active))) return;
  // Looked at again: the folder may have changed while git was asked.
  const still = checkedFolder(project.path, 'features', fid).dir;
  if (still !== null) oldHistory(still, limit).forEach(remove);
}

export async function cleanHistory({ projects, days, active }: Cleanup): Promise<void> {
  if (days === 'forever') return;
  const limit = Date.now() - days * DAY_MS;
  for (const project of projects) {
    for (const fid of featureFolders(project.path)) {
      try {
        await cleanFeature(project, fid, limit, active);
      } catch (error) {
        console.warn(`history: ${project.id}/${fid} was not cleaned up: ${(error as Error).message}`);
      }
    }
  }
}
