// Waits for the step-finished line after a Pause: the first `step`, `phase`, `review-done` or `story-committed` line
// written to progress.log, or a changed `step=` in feature-state.md. The script that saves a step writes its line at
// once after it, so a changed step with no line is given a moment for one, and then counts by itself.
import path from 'node:path';
import { checkedFolder, readFeatureText } from './feature-file.js';
import { readFeatureState } from './readers/feature-state.js';
import { readProgressLog } from './readers/progress-log.js';
import { touchesFeature } from './watch.js';
import type { WatchListener } from './watch.js';

const EVENTS: ReadonlySet<string> = new Set(['step', 'phase', 'review-done', 'story-committed']);
// The folder is also read this often, in case a change is not reported.
const REREAD_MS = 2000;
// How long the line of a changed step is waited for.
const LINE_GRACE_MS = 2000;

export interface StepWatch {
  readonly projectDir: string;
  readonly projectId: string;
  readonly fid: string;
  readonly subscribe: (listener: WatchListener) => () => void;
  // Called once.
  readonly onStep: () => void;
}

interface Seen {
  // Each step-finished line and how often it stands there; null when the log could not be read.
  readonly lines: ReadonlyMap<string, number> | null;
  // Story -> its saved step; null when the state could not be read whole.
  readonly steps: ReadonlyMap<string, string> | null;
}

// A missing file is empty; one that cannot be read is null.
function textOf(dir: string, name: string): string | null {
  const read = readFeatureText(path.join(dir, name), name);
  return read.warning === undefined ? (read.text ?? '') : null;
}

// Only whole lines count: the last one may still be written.
function linesOf(text: string): ReadonlyMap<string, number> {
  const whole = text.slice(0, text.lastIndexOf('\n') + 1);
  return readProgressLog(whole)
    .filter((line) => EVENTS.has(line.event))
    .map((line) => JSON.stringify(line))
    .reduce((counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1), new Map<string, number>());
}

// A state file that does not end with a newline is half written.
function stepsOf(text: string): ReadonlyMap<string, string> | null {
  if (!text.endsWith('\n')) return null;
  return new Map(readFeatureState(text).stories.flatMap((s) => (s['step'] ? [[s.sid, s['step']] as const] : [])));
}

function look(projectDir: string, fid: string): Seen {
  const dir = checkedFolder(projectDir, 'features', fid).dir;
  if (dir === null) return { lines: null, steps: null };
  const log = textOf(dir, 'progress.log');
  const state = textOf(dir, 'feature-state.md');
  return { lines: log === null ? null : linesOf(log), steps: state === null ? null : stepsOf(state) };
}

// What shows that a step has finished: a new line, or only a changed step.
function finished(before: Seen, now: Seen): 'line' | 'state' | null {
  const { lines, steps } = before;
  if (lines !== null && now.lines !== null && [...now.lines].some(([line, count]) => count > (lines.get(line) ?? 0))) return 'line';
  if (steps === null || now.steps === null) return null;
  // A story that had no step has only started, not finished one.
  return [...now.steps].some(([sid, step]) => steps.has(sid) && steps.get(sid) !== step) ? 'state' : null;
}

// Reads what is there before it returns, so that no line written afterwards is missed. Returns what stops the wait.
export function watchStep({ projectDir, projectId, fid, subscribe, onStep }: StepWatch): () => void {
  let before = look(projectDir, fid);
  let done = false;
  let grace: NodeJS.Timeout | undefined;
  const fire = (): void => {
    stop();
    onStep();
  };
  const check = (): void => {
    if (done) return;
    const now = look(projectDir, fid);
    const shown = finished(before, now);
    if (shown === 'line') return fire();
    if (shown === 'state') {
      grace ??= setTimeout(fire, LINE_GRACE_MS);
      return;
    }
    // What could not be read at first is compared from the first time it can.
    before = { lines: before.lines ?? now.lines, steps: before.steps ?? now.steps };
  };
  const unsubscribe = subscribe(({ project, relPath }) => {
    if (project === projectId && touchesFeature(relPath, fid)) check();
  });
  const timer = setInterval(check, REREAD_MS);
  timer.unref();
  function stop(): void {
    done = true;
    clearTimeout(grace);
    clearInterval(timer);
    unsubscribe();
  }
  return stop;
}
