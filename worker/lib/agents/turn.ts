// Where a run's turn stands: whether it is over, what is still going on behind it, and when the input is closed. It
// is told in the worker's own words; lib/agents/claude.ts reads them from the program's lines.
import type { AgentStatus } from './adapter.js';

// How long the input stays open after the last turn when what is left is not a sub-agent.
export interface Waits {
  // Only shell commands are still running.
  readonly shellMs: number;
  // The last background task ended and no new turn has begun.
  readonly quietMs: number;
}

export interface TurnOptions {
  readonly waits: Waits;
  readonly close: () => void;
  readonly onStatus: (status: AgentStatus) => void;
}

export interface Turn {
  // A turn begins.
  started(): void;
  ended(): void;
  // The program has said what it is doing: idle, or not.
  idle(idle: boolean): void;
  // The whole list of live background tasks: how many, whether one of them reports back by itself and whether one
  // is a shell command.
  background(total: number, agents: boolean, shellTask: boolean): void;
  // Something of the turn arrived. `tool`: a tool was used or answered, so a usage limit no longer holds it.
  working(tool: boolean): void;
  // A request is tried again, not before `until` (ms).
  retry(until: number): void;
  // The usage limit stopped a request; `resetsAt` (ms) is null when it is not told.
  limited(resetsAt: number | null): void;
  unlimited(): void;
  context(tokens: number, window: number): void;
  // As AgentRun.finish.
  finish(over?: boolean): void;
  // Tells the status when it has changed. Called once the events of a line are out.
  report(): void;
}

interface State {
  readonly turnOver: boolean;
  readonly idle: boolean;
  readonly tellsIdle: boolean;
  readonly total: number;
  readonly agents: boolean;
  readonly shellTask: boolean;
  // How often the list has changed, and whether it emptied after the turn.
  readonly changes: number;
  readonly emptied: boolean;
  readonly retryUntil: number | null;
  readonly limit: AgentStatus['limit'];
  readonly context: AgentStatus['context'];
}

const START: State = {
  turnOver: false, idle: false, tellsIdle: false, total: 0, agents: false, shellTask: false, changes: 0, emptied: false,
  retryUntil: null, limit: null, context: null,
};

// Closes the input once it is asked to: the program waits for background work for a limited time only and then stops
// it, so the input stays open while a sub-agent is listed (docs/claude-cli.md).
function createCloser({ waits, close }: TurnOptions, state: () => State) {
  let finishing = false;
  let shellMs = waits.shellMs;
  let timer: NodeJS.Timeout | undefined;
  const closeAfter = (ms: number): void => {
    timer = setTimeout(close, ms);
    timer.unref();
  };
  // `changed`: the list has just changed, so a turn may be about to report it.
  const decide = (changed: boolean): void => {
    clearTimeout(timer);
    const { turnOver, agents, total } = state();
    if (!finishing || !turnOver || agents) return;
    if (total > 0) closeAfter(shellMs);
    else if (changed) closeAfter(waits.quietMs);
    else close();
  };
  return {
    decide,
    // A turn after an earlier one: its own end asks again. A finish asked before the first turn stands.
    newTurn: (after: boolean): void => {
      if (after) finishing = false;
      clearTimeout(timer);
    },
    finish: (over?: boolean): void => {
      shellMs = over === true ? waits.quietMs : waits.shellMs;
      finishing = true;
      decide(false);
    },
  };
}

// Settled: the turn is over, the program is idle and there is nothing left that the run is still waited for. A shell
// command, or a list that has just emptied, is given the same time as before the input is closed.
function createSettler(waits: Waits, state: () => State, onSettled: () => void) {
  let settled = false;
  let basis: number | null = null;
  let timer: NodeJS.Timeout | undefined;
  return {
    settled: (): boolean => settled,
    decide: (): void => {
      const { turnOver, idle, agents, total, emptied, changes } = state();
      const due = turnOver && idle && !agents;
      // A wait that is on is not begun again by a repeated state.
      if (due && (settled || basis === changes)) return;
      clearTimeout(timer);
      settled = false;
      basis = due ? changes : null;
      if (!due) return;
      const wait = total > 0 ? waits.shellMs : emptied ? waits.quietMs : 0;
      if (wait === 0) {
        settled = true;
        return;
      }
      timer = setTimeout(() => {
        settled = true;
        onSettled();
      }, wait);
      timer.unref();
    },
  };
}

export function createTurn(options: TurnOptions): Turn {
  let state = START;
  let told = '';
  const current = (): State => state;
  const closer = createCloser(options, current);
  const report = (): void => {
    const { turnOver, tellsIdle, shellTask, agents, retryUntil, limit, context } = state;
    const settled = settler.settled();
    const commandRunning = turnOver && !agents && shellTask && !settled;
    const status: AgentStatus = { turnOver, tellsIdle, settled, commandRunning, retryUntil, limit, context };
    const text = JSON.stringify(status);
    if (text === told) return;
    told = text;
    options.onStatus(status);
  };
  const settler = createSettler(options.waits, current, report);
  const set = (changes: Partial<State>): void => {
    state = { ...state, ...changes };
    settler.decide();
  };
  return {
    started: () => {
      const after = state.turnOver;
      set({ turnOver: false, emptied: false, ...(after ? { idle: false, limit: null, retryUntil: null } : {}) });
      closer.newTurn(after);
    },
    ended: () => {
      set({ turnOver: true, retryUntil: null });
      // For a caller that asked before the turn was over.
      closer.decide(false);
    },
    idle: (idle) => set({ idle, tellsIdle: true }),
    background: (total, agents, shellTask) => {
      set({ total, agents, shellTask, changes: state.changes + 1, emptied: state.turnOver && total === 0 });
      closer.decide(true);
    },
    working: (tool) => set({ retryUntil: null, ...(tool ? { limit: null } : {}) }),
    retry: (retryUntil) => set({ retryUntil }),
    limited: (resetsAt) => set({ limit: { resetsAt } }),
    unlimited: () => set({ limit: null }),
    context: (tokens, window) => set({ context: { tokens, window } }),
    finish: closer.finish,
    report,
  };
}
