// What a card says of a build that is pausing, paused or parked, read from the files each time.
import fs from 'node:fs';
import path from 'node:path';
import { loadFeature } from './board-files.js';
import { controlOf, stepWords } from './controls.js';
import type { Project } from './projects.js';
import type { QueueEntry } from './queue.js';
import { runKey } from './runs-file.js';
import type { RunEntry } from './runs-file.js';

export interface CardControl {
  readonly control: 'pausing' | 'paused' | 'parked';
  readonly status: string;
  // Of a parked one: the git lock left behind, to end what its card says.
  readonly note?: string;
}

// The lock files that are still there, named from the project folder.
function lockNote(project: Project | undefined, entry: RunEntry | undefined): string {
  const left = (entry?.locks ?? []).filter((lock) => fs.existsSync(lock));
  if (project === undefined || left.length === 0) return '';
  return ` · git lock left behind: ${left.map((lock) => path.relative(project.path, lock)).join(', ')}`;
}

function pausing({ left, finishing }: RunEntry): CardControl {
  const what = left !== undefined ? ` · a process would not stop: ${left}` : finishing === undefined ? '' : ` · finishing ${finishing} first`;
  return { control: 'pausing', status: `Pausing${what}` };
}

function parked(project: Project | undefined, fid: string, entry: RunEntry | undefined): CardControl {
  const facts = project === undefined ? null : loadFeature(project.path, project.id, fid).value;
  const step = facts === null ? undefined : stepWords(facts.state);
  const note = lockNote(project, entry);
  return { control: 'parked', status: `Parked by you${step === undefined ? '' : ` · ${step}`}${note}`, note };
}

// By `<project>/<fid>`. `holders` are the Features that hold a slot.
export function controlsOf(
  projects: readonly Project[],
  runs: readonly RunEntry[],
  queue: readonly QueueEntry[],
  holders: ReadonlySet<string>,
): ReadonlyMap<string, CardControl> {
  const projectOf = (id: string): Project | undefined => projects.find((p) => p.id === id);
  const found = new Map<string, CardControl>();
  const queuedParked = new Map(queue.filter((e) => e.parked === true).map((e) => [runKey(e.project, e.fid), e]));
  const saved = new Map(runs.map((r) => [runKey(r.project, r.fid), r]));
  for (const key of new Set([...queuedParked.keys(), ...saved.keys()])) {
    const run = saved.get(key);
    const { project, fid } = (run ?? queuedParked.get(key)) as { project: string; fid: string };
    const control = controlOf(run, queuedParked.has(key), holders.has(key));
    if (control === 'parked') found.set(key, parked(projectOf(project), fid, run));
    else if (control === 'paused') found.set(key, { control, status: `Paused${lockNote(projectOf(project), run)}` });
    else if (control !== null) found.set(key, pausing(run as RunEntry));
    // A run whose program ended by itself and whose processes could not all be ended: said as for a pausing run.
    else if (run?.state === 'running' && run.left !== undefined) found.set(key, pausing(run));
  }
  return found;
}
