// The boundary between the worker and a coding tool (D6.1).
import type { AgentEvent } from './events.js';

export interface RunRequest {
  readonly cwd: string;
  readonly sessionId: string;
  // false: a new session with this id; true: carry the session with this id on.
  readonly resume: boolean;
  // The environment the program is started from.
  readonly env: NodeJS.ProcessEnv;
}

export interface AgentRun {
  readonly pid: number;
  // One message from the user.
  send(text: string): void;
  // No more messages: the program ends once its work, background work included, is over. Called at each turn's end.
  // `over`: nothing is left to build, so a shell that is still running is not waited for long.
  finish(over?: boolean): void;
  // Ends the program and its child processes, also those left after it has gone; says why when one is still there.
  end(): Promise<string | null>;
}

// What a tool call does to the files of the work folder.
export type ToolEffect =
  | { readonly kind: 'shell' }
  | { readonly kind: 'writes'; readonly paths: readonly string[] }
  | { readonly kind: 'none' };

export interface AgentAdapter {
  // Whether a run can start here; `reason` says why not.
  check(): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  start(request: RunRequest, onEvent: (event: AgentEvent) => void): AgentRun;
  effectOf(tool: string, input: unknown): ToolEffect;
}
