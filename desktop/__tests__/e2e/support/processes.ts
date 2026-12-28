// The process list, to see which workers run and whose they are.
import { spawnSync } from 'node:child_process';

export interface Proc { readonly pid: number; readonly parent: number; readonly command: string }

export function processes(): Proc[] {
  if (process.platform === 'win32') {
    const listed = spawnSync('powershell', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return (JSON.parse(listed.stdout) as { ProcessId: number; ParentProcessId: number; CommandLine: string | null }[])
      .map((p) => ({ pid: p.ProcessId, parent: p.ParentProcessId, command: p.CommandLine ?? '' }));
  }
  const listed = spawnSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) throw new Error(`ps failed: ${listed.stderr}`);
  return listed.stdout.split('\n').flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return found ? [{ pid: Number(found[1]), parent: Number(found[2]), command: found[3]! }] : [];
  });
}

export const commandOf = (pid: number): string =>
  (processes().find((p) => p.pid === pid)?.command ?? '').replaceAll('\\', '/');

const isWorker = (p: Proc) => p.command.replaceAll('\\', '/').includes('worker/dist/lib/main.js');

export const workerPids = (): number[] => processes().filter(isWorker).map((p) => p.pid);

export const workersOf = (parent: number): number[] =>
  processes().filter((p) => p.parent === parent && isWorker(p)).map((p) => p.pid);

// Every worker somewhere under one of these processes, so other tests' workers on the machine are not
// counted. Windows keeps the id of a parent that has ended, so a worker left by one is still found there.
export function workersUnder(roots: readonly number[]): number[] {
  const all = processes();
  const parents = new Map(all.map((p) => [p.pid, p.parent]));
  const isUnder = (pid: number) => {
    const seen = new Set<number>();
    for (let at = parents.get(pid); at !== undefined && !seen.has(at); at = parents.get(at)) {
      if (roots.includes(at)) return true;
      seen.add(at);
    }
    return false;
  };
  return all.filter((p) => isWorker(p) && isUnder(p.pid)).map((p) => p.pid);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// For the end of a test: waits for its workers to go, asks any that stays to stop, and says so.
export async function endWorkers(pids: readonly number[]): Promise<void> {
  const wanted = [...new Set(pids)];
  const until = Date.now() + 20_000;
  while (wanted.some(isAlive) && Date.now() < until) await new Promise((done) => setTimeout(done, 100));
  const left = wanted.filter((pid) => isAlive(pid) && commandOf(pid).includes('worker/dist/lib/main.js'));
  for (const pid of left) process.kill(pid);
  if (left.length > 0) throw new Error(`a worker the test's app started was still running: ${left.join(', ')}`);
}
