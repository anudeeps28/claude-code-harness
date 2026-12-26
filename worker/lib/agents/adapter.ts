// The boundary between the worker and a coding tool (D6.1).
import type { Ended } from '../spawn.js';
import type { AgentEvent } from './events.js';

export interface RunRequest {
  readonly cwd: string;
  readonly sessionId: string;
  // false: a new session with this id; true: carry the session with this id on.
  readonly resume: boolean;
  // The environment the program is started from.
  readonly env: NodeJS.ProcessEnv;
}

// What the worker needs to know of a run that is no event of it.
export interface AgentStatus {
  // The turn is over and no new one has begun.
  readonly turnOver: boolean;
  // Whether the program says when it is idle; without that a run is never `settled`.
  readonly tellsIdle: boolean;
  // The turn is over, the program is idle, and nothing is left that is still waited for.
  readonly settled: boolean;
  // The turn is over and a shell command is still waited for.
  readonly commandRunning: boolean;
  // A request is tried again, not before this time (ms).
  readonly retryUntil: number | null;
  // The usage limit stopped a request; `resetsAt` (ms) is null when it is not told.
  readonly limit: { readonly resetsAt: number | null } | null;
  // The orchestrator's latest message against its model's window; null until both are known.
  readonly context: { readonly tokens: number; readonly window: number } | null;
}

export interface AgentRun {
  readonly pid: number;
  // One message from the user.
  send(text: string): void;
  // No more messages: the program ends once its work, background work included, is over. Called once the Feature's
  // files hold a question, a plan gate, a stuck story, a PR or a finish, and at each turn's end of a program that
  // does not tell when it is idle. A run that is not asked stays on and waits.
  // `over`: nothing is left to build, so a shell that is still running is not waited for long.
  finish(over?: boolean): void;
  // Whether the sub-agent of this id is gone, so that what it left unanswered is never answered.
  // Absent when the tool cannot tell.
  helperGone?(agentId: string): boolean;
  // Ends the program and its child processes, also those left after it has gone; says why when one is still there.
  end(): Promise<Ended>;
}

// What a tool call does to the files of the work folder.
export type ToolEffect =
  | { readonly kind: 'shell' }
  | { readonly kind: 'writes'; readonly paths: readonly string[] }
  | { readonly kind: 'none' };

export interface AgentAdapter {
  // Whether a run can start here; `reason` says why not.
  check(): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  start(request: RunRequest, onEvent: (event: AgentEvent) => void, onStatus?: (status: AgentStatus) => void): AgentRun;
  effectOf(tool: string, input: unknown): ToolEffect;
}
