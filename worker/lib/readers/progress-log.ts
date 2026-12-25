// Reads progress.log lines: `[harness] ts=... feature=... story=... event=... phase=... detail="..."` (ARCHITECTURE.md section 7).
// A field the line does not carry is the empty string; any other line is skipped.
import { scanPairs } from './kv.js';

export interface ProgressLine {
  readonly ts: string;
  readonly feature: string;
  readonly story: string;
  readonly event: string;
  readonly phase: string;
  readonly detail: string;
}

const PREFIX = '[harness] ';

const RUN_EVENTS: ReadonlySet<string> = new Set(['run-started', 'run-resumed', 'run-finished', 'pr-opened']);

// The last line about the run as a whole, or null.
export function lastRunEvent(log: readonly ProgressLine[]): string | null {
  return log.filter((l) => RUN_EVENTS.has(l.event)).at(-1)?.event ?? null;
}

export function readProgressLog(text: string): readonly ProgressLine[] {
  const lines: ProgressLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.startsWith(PREFIX)) continue;
    const pairs = scanPairs(raw.slice(PREFIX.length), false);
    if (pairs === null) continue;
    const get = (key: string): string => pairs.find(([k]) => k === key)?.[1] ?? '';
    lines.push({ ts: get('ts'), feature: get('feature'), story: get('story'), event: get('event'), phase: get('phase'), detail: get('detail') });
  }
  return lines;
}
