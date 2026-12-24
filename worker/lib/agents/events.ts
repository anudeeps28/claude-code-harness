// The common event format of every agent adapter; the kinds and fields are the ones the README lists.

export type EventKind =
  | { readonly kind: 'started' }
  | { readonly kind: 'text'; readonly text: string; readonly partial: boolean }
  | { readonly kind: 'thinking'; readonly text: string; readonly partial: boolean }
  | { readonly kind: 'tool-call'; readonly callId: string; readonly tool: string; readonly input: unknown }
  | { readonly kind: 'tool-result'; readonly callId: string; readonly result: unknown; readonly isError: boolean }
  | { readonly kind: 'question'; readonly text: string }
  | { readonly kind: 'denied'; readonly tool: string; readonly reason: string }
  | { readonly kind: 'turn-ended'; readonly text: string }
  | { readonly kind: 'usage'; readonly tokens: number; readonly window: number }
  | { readonly kind: 'ended'; readonly reason: string };

// What an adapter reports. `agent` is `orchestrator` or the sub-agent's type.
export type AgentEvent = EventKind & { readonly agent: string; readonly agentId?: string };

// What the run stream sends.
export type RunEvent = AgentEvent & { readonly ts: string; readonly project: string; readonly fid: string; readonly run: string };
