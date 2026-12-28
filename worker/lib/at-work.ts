// Which sub-agents of a run of the worker's are at work now, from its events: a saved step is written only when it
// ends, so a sub-agent in its first long command has none, and of several at work only one saved last.
import type { AgentEvent } from './agents/events.js';

export interface AtWork {
  readonly agent: string;
  readonly agentId: string;
}

export interface AtWorkWatch {
  event(event: AgentEvent): void;
  // In the order they were first seen.
  list(): readonly AtWork[];
}

interface Seen {
  readonly agent: string;
  // Its tool calls with no result yet.
  readonly open: ReadonlySet<string>;
}

function callsAfter(open: ReadonlySet<string>, event: AgentEvent): ReadonlySet<string> {
  if (event.kind === 'tool-call') return new Set([...open, event.callId]);
  if (event.kind !== 'tool-result') return open;
  return new Set([...open].filter((id) => id !== event.callId));
}

// `gone`: whether the sub-agent of this id is gone; undefined where the tool cannot tell, and it is then at work
// while a call of it is open.
export function createAtWork(gone: (agentId: string) => boolean | undefined): AtWorkWatch {
  let seen: ReadonlyMap<string, Seen> = new Map();
  return {
    event: (event) => {
      if (event.kind === 'ended') seen = new Map();
      if (event.kind === 'ended' || event.agent === 'orchestrator') return;
      const id = event.agentId ?? event.agent;
      const open = callsAfter(seen.get(id)?.open ?? new Set(), event);
      seen = new Map(seen).set(id, { agent: event.agent, open });
    },
    list: () => [...seen].flatMap(([agentId, { agent, open }]) =>
      ((gone(agentId) ?? open.size === 0) ? [] : [{ agent, agentId }])),
  };
}
