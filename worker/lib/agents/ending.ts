// How a run's program ends: reported once, and every process of it gone.
import type { Child, Ended, Tree } from '../spawn.js';

// After the program exits, its output gets this long to close before the run is reported ended anyway.
const CLOSE_WAIT_MS = 2000;
const STDERR_TAIL = 500;
// How long an ended run is waited for.
const END_WAIT_MS = CLOSE_WAIT_MS + 3000;

// True when `done` settles within `ms`.
async function settlesWithin(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const settled = await Promise.race([done.then(() => true), late]);
  clearTimeout(timer);
  return settled;
}

export async function endRun(pid: number, outcome: Outcome, tree: Tree): Promise<Ended> {
  if (!outcome.exited()) outcome.stop();
  const { why, leftOn } = await tree.end();
  if (why !== null) return { why: `claude (process ${pid}) could not be ended: ${why}`, leftOn };
  return { why: (await settlesWithin(outcome.done, END_WAIT_MS)) ? null : `claude (process ${pid}) has not exited`, leftOn };
}

export interface Outcome {
  // Settles once the `ended` event has been reported.
  readonly done: Promise<void>;
  exited(): boolean;
  stop(): void;
}

// Reports `ended` once, after the output is closed.
export function watchExit(child: Child, onEnded: (reason: string) => void): Outcome {
  let stopped = false;
  let exited = false;
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-STDERR_TAIL)));
  const done = new Promise<void>((resolve) => {
    let reported = false;
    const report = (code: number | null) => {
      if (reported) return;
      reported = true;
      const failed = `claude exited with ${code === null ? 'a signal' : `code ${code}`}${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`;
      onEnded(stopped ? 'stopped' : code === 0 ? 'finished' : failed);
      resolve();
    };
    child.on('error', (error) => {
      stderr = error.message;
      report(null);
    });
    child.on('exit', (code) => {
      exited = true;
      setTimeout(() => report(code), CLOSE_WAIT_MS).unref();
    });
    child.on('close', (code) => report(code));
  });
  return { done, exited: () => exited, stop: () => (stopped = true) };
}
