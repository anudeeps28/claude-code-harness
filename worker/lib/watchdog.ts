// What a run of the worker shows beyond its files: waiting, stuck, or why it is quiet. It never ends anything.
import fs from 'node:fs';
import path from 'node:path';
import type { AgentStatus } from './agents/adapter.js';
import { checkedFolder } from './feature-file.js';
import type { Project } from './projects.js';

export type LiveView =
  | { readonly kind: 'waiting'; readonly lastMessage: string }
  | { readonly kind: 'stuck'; readonly minutes: number }
  | { readonly kind: 'limit' }
  | { readonly kind: 'retry' }
  | { readonly kind: 'command' }
  // Nothing to say: the card is the files' own.
  | { readonly kind: 'busy' };

// What the run's events have shown.
export interface Activity {
  // When the last one that shows progress arrived (ms).
  readonly lastStepAt: number;
  // The shell commands that have no result yet, each with the id of the sub-agent that runs it, '' for the
  // orchestrator's. No other tool excuses silence.
  readonly running: ReadonlyMap<string, string>;
  // The text the last turn ended with.
  readonly lastMessage: string;
}

export interface Watched {
  readonly status: AgentStatus;
  readonly activity: Activity;
  // When a file that counts as a step last changed (ms).
  readonly filesAt: number;
  readonly limitMs: number;
  readonly now: number;
}

const STEP_FILES = ['feature-state.md', 'progress.log'];
const MINUTE = 60 * 1000;

// How long without a new step is stuck: the person's setting, or what a test gives instead.
export const limitMsOf = ({ watchdogMinutes }: { readonly watchdogMinutes: number }, override?: number): number =>
  override ?? watchdogMinutes * MINUTE;

// Two looks further apart than this had the computer asleep between them: that time is no silence.
const SLEPT_MS = MINUTE;

export function slept(activity: Activity, lookedAt: number, now: number): Activity {
  const gap = now - lookedAt;
  return gap <= SLEPT_MS ? activity : { ...activity, lastStepAt: Math.min(now, activity.lastStepAt + gap) };
}

// When /implement last saved something of the Feature (ms); 0 when it has not. A link is not followed.
export function filesChangedAt(project: Project, fid: string): number {
  const { dir } = checkedFolder(project.path, 'features', fid);
  if (dir === null) return 0;
  return Math.max(
    0,
    ...STEP_FILES.map((name) => {
      try {
        const info = fs.lstatSync(path.join(dir, name));
        return info.isFile() ? info.mtimeMs : 0;
      } catch {
        return 0;
      }
    }),
  );
}

// A usage limit and a retry are not silence, so the time without a step is counted from their end.
export function viewOf({ status, activity, filesAt, limitMs, now }: Watched): LiveView {
  const { limit, retryUntil, settled, commandRunning } = status;
  // With no reset time there is nothing to wait for once the turn is over.
  const held = limit !== null && (limit.resetsAt === null ? !status.turnOver : now < limit.resetsAt);
  if (held) return { kind: 'limit' };
  if (settled) return { kind: 'waiting', lastMessage: activity.lastMessage };
  const quiet = now - Math.max(activity.lastStepAt, filesAt, retryUntil ?? 0, limit?.resetsAt ?? 0);
  if (quiet >= limitMs) {
    return commandRunning || activity.running.size > 0 ? { kind: 'command' } : { kind: 'stuck', minutes: Math.floor(quiet / MINUTE) };
  }
  return retryUntil === null ? { kind: 'busy' } : { kind: 'retry' };
}
