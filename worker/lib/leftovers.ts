// The saved runs a worker finds on its home: those of another live worker, and those a dead one left behind.
import fs from 'node:fs';
import path from 'node:path';
import { isLater } from './process-family.js';
import { readProjects } from './projects.js';
import { settleEnded } from './run-end.js';
import type { RunEntry } from './runs-file.js';
import { bootId, commandLineOf, endTree, groupInTable, groupLeft, refused, startOf } from './spawn.js';
import type { Reading, Spawned, Start } from './spawn.js';

// What this worker saves with its runs, so that another can tell it from a later process with the same id. A run saved
// without it stays refused while a process that is old enough has this one's id, so a failed read is tried once more.
export async function ownStart(): Promise<string | undefined> {
  const first = await startOf(process.pid);
  const found = first.state === 'read' ? first : await startOf(process.pid);
  return found.state === 'read' ? found.line : undefined;
}

// What is asked of the system about a saved run; a test gives its own.
export interface Probe {
  startOf(pid: number): Promise<Start>;
  commandLineOf(pid: number): Promise<Reading>;
  // Whether the system refuses this worker the process.
  refused(pid: number): boolean;
  // Which start of the computer this is; undefined when that cannot be told.
  bootId(): Promise<string | undefined>;
  groupLeft(pid: number): boolean;
  groupInTable(pid: number): Promise<boolean>;
  endTree(pid: number, of: Spawned): Promise<string | null>;
}

const REAL: Probe = { startOf, commandLineOf, refused, bootId, groupLeft, groupInTable, endTree };

// Whether the computer has surely been started again since the run was saved. The time since its start does not tell:
// a clock that is set forward looks the same.
async function restarted(entry: RunEntry, probe: Probe): Promise<boolean> {
  if (entry.boot === undefined) return false;
  const now = await probe.bootId();
  return now !== undefined && now !== entry.boot;
}

// A moment, in ms, by which the run's program had started. An entry saved without one was written before runs.json was
// last, so that time does; a later start of any process is then no start of that program.
function startedBy(home: string, entry: RunEntry): number {
  if (entry.startedBy !== undefined) return entry.startedBy;
  try {
    return fs.statSync(path.join(home, 'runs.json')).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

// Whether a worker other than this one owns the run and is still there. One that cannot be read counts as there, unless
// the computer has been restarted since.
async function anotherWorkerOwns(entry: RunEntry, by: number, probe: Probe): Promise<boolean> {
  if (entry.owner === undefined || entry.owner === process.pid) return false;
  const found = await probe.startOf(entry.owner);
  if (found.state === 'gone') return false;
  // Saved without the owner's start, any process that is old enough counts.
  if (found.state === 'read') return entry.ownerStart === undefined ? !isLater(found.at, by) : found.line === entry.ownerStart;
  if (probe.refused(entry.owner) || await restarted(entry, probe)) return false;
  console.warn(`runs: worker ${entry.owner} could not be read, so its run of ${entry.fid} is left alone`);
  return true;
}

function stays(why: string): string {
  console.warn(`runs: ${why}`);
  return why;
}

// Ends the process of a saved run, and what it started, when it is surely that run's; says why when it may be and was not
// ended. Only a process whose command line carries the saved session id is ours: a process id may have been reused.
async function endOwn(entry: RunEntry, by: number, probe: Probe): Promise<string | null> {
  const { pid, fid, run } = entry;
  // Read first: a process that names the session after it is the one that started then, or has taken its id since.
  const start = await probe.startOf(pid);
  if (isLater(start.at, by)) return null;
  const asked = Date.now();
  const found = await probe.commandLineOf(pid);
  if (found.state === 'unread') return probe.refused(pid) || await restarted(entry, probe) ? null : `the command line of process ${pid} could not be read, so the run of ${fid} stays saved as running`;
  if (found.state === 'read' && found.line.includes(run)) {
    // As when the worker that started it ran under sudo and this one does not.
    if (probe.refused(pid)) return `process ${pid} runs as another user, so the run of ${fid} is not ended and stays saved as running`;
    if (start.started === undefined) return `the start of process ${pid} could not be read, so the run of ${fid} is not ended and stays saved as running`;
    const failed = await probe.endTree(pid, { started: start.started, exited: () => true, until: () => asked });
    return failed === null ? null : `the leftover run of ${fid} could not be ended: ${failed}`;
  }
  // Its program has gone and what it started has not: with no command line to know them by, they are not ended.
  const left = found.state === 'gone' && (probe.groupLeft(pid) || await probe.groupInTable(pid));
  if (left && !(await restarted(entry, probe))) return `processes of group ${pid} are still there, so the run of ${fid} stays saved as running`;
  return null;
}

// Ends what is left of a saved run and saves it as ended; says why when it stays saved as running.
export async function endLeftover(home: string, entry: RunEntry, probe: Probe = REAL): Promise<string | null> {
  // Before anything here writes runs.json again.
  const by = startedBy(home, entry);
  if (await anotherWorkerOwns(entry, by, probe)) return `another worker on this home is running ${entry.fid}`;
  const why = await endOwn(entry, by, probe);
  if (why !== null) return stays(why);
  await settleEnded(home, readProjects(home).find((p) => p.id === entry.project), entry);
  return null;
}
