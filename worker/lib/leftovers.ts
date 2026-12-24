// The saved runs a worker finds on its home: those of another live worker, and those a dead one left behind.
import { readProjects } from './projects.js';
import { settleEnded } from './run-end.js';
import type { RunEntry } from './runs-file.js';
import { commandLineOf, endTree, groupLeft, startOf } from './spawn.js';

// What this worker saves with its runs, so that another can tell it from a later process with the same id. A run saved
// without it stays refused while any process has this one's id, so a failed read is tried once more.
export async function ownStart(): Promise<string | undefined> {
  const first = await startOf(process.pid);
  const found = first.state === 'read' ? first : await startOf(process.pid);
  return found.state === 'read' ? found.line : undefined;
}

// Whether a worker other than this one owns the run and is still there. One that cannot be read counts as there.
async function anotherWorkerOwns(entry: RunEntry): Promise<boolean> {
  if (entry.owner === undefined || entry.owner === process.pid) return false;
  const found = await startOf(entry.owner);
  if (found.state === 'gone') return false;
  if (found.state === 'read') return entry.ownerStart === undefined || found.line === entry.ownerStart;
  console.warn(`runs: worker ${entry.owner} could not be read, so its run of ${entry.fid} is left alone`);
  return true;
}

function stays(why: string): string {
  console.warn(`runs: ${why}`);
  return why;
}

// Ends what is left of a saved run and saves it as ended; says why when it stays saved as running.
// Only a process whose command line carries the saved session id is ours: a process id may have been reused.
export async function endLeftover(home: string, entry: RunEntry): Promise<string | null> {
  if (await anotherWorkerOwns(entry)) return `another worker on this home is running ${entry.fid}`;
  const found = await commandLineOf(entry.pid);
  if (found.state === 'unread') {
    return stays(`the command line of process ${entry.pid} could not be read, so the run of ${entry.fid} stays saved as running`);
  }
  if (found.state === 'read' && found.line.includes(entry.run)) {
    const failed = await endTree(entry.pid);
    if (failed !== null) return stays(`the leftover run of ${entry.fid} could not be ended: ${failed}`);
  } else if (found.state === 'gone' && groupLeft(entry.pid)) {
    // Its program has gone and what it started has not: with no command line to know them by, they are not ended.
    return stays(`processes of group ${entry.pid} are still there, so the run of ${entry.fid} stays saved as running`);
  }
  await settleEnded(home, readProjects(home).find((p) => p.id === entry.project), entry);
  return null;
}
