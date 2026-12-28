// Reads progress.log lines: `[harness] ts=... feature=... story=... event=... phase=... detail="..."` (ARCHITECTURE.md section 7).
// A field the line does not carry is the empty string; any other line is skipped.
import type { StoryState } from './feature-state.js';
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

// The PR a `pr-opened` line names, written `PR #97` or `PR 97`; undefined when it names none.
export const prNumberOf = (detail: string): string | undefined => /(?:#|\bPR )(\d+)/.exec(detail)?.[1];

interface Logged {
  readonly log: readonly ProgressLine[];
  readonly state: { readonly stories: readonly StoryState[] };
}

// The rows still ahead: in no merged PR, and not skipped.
const isAhead = (story: StoryState): boolean => !story['merged'] && story.status !== 'skipped';

// The log without the `pr-opened` and `run-finished` lines that no longer end the build, being from before work still to
// do or done since: those before the last `story-added` line whose story still has a row that is work (a dropped one
// leaves its line behind, and a skipped one is never built) and, with a story ahead, those of a PR that a row names as
// merged, with the finish after it. The implement module keeps the same rule.
export function currentLog({ log, state: { stories } }: Logged): readonly ProgressLine[] {
  const rows = new Set(stories.filter((s) => s.status !== 'skipped').map((s) => s.sid));
  const added = log.reduce((at, l, i) =>
    (l.event === 'story-added' && (l.story === '' || l.story === '-' || rows.has(l.story)) ? i : at), -1);
  const merged = new Set(stories.some(isAhead) ? stories.flatMap((s) => (s['merged'] ? [s['merged']] : [])) : []);
  const start: { readonly lines: readonly ProgressLine[]; readonly earlier: boolean } = { lines: [], earlier: false };
  return log.reduce(({ lines, earlier }, line, i) => {
    if (line.event !== 'pr-opened' && line.event !== 'run-finished') return { lines: [...lines, line], earlier };
    const old = line.event === 'pr-opened' ? merged.has(prNumberOf(line.detail) ?? '') : earlier;
    return { lines: i > added && !old ? [...lines, line] : lines, earlier: old };
  }, start).lines;
}

const endsBuild = (log: readonly ProgressLine[]): boolean => log.some((l) => l.event === 'pr-opened' || l.event === 'run-finished');

// The log says a PR or a finish, and none of those ends the build: the Feature goes on after it.
export const carriedOn = (logged: Logged): boolean => endsBuild(logged.log) && !endsBuild(currentLog(logged));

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
