// What a `claude` run prints, line by line, for the waiting, watchdog and context tests (not a test file). The lines
// that fixtures/claude-stream.jsonl does not hold (session state, retry, usage limit) are written by hand.
export const MODEL = 'claude-test-1';

export const INIT = { type: 'system', subtype: 'init', model: MODEL };

export const sessionState = (state: 'idle' | 'running') => ({ type: 'system', subtype: 'session_state_changed', state });

export const backgroundTasks = (...types: readonly string[]) => ({
  type: 'system', subtype: 'background_tasks_changed', tasks: types.map((task_type) => ({ task_type })),
});

export interface Usage {
  readonly input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_read_input_tokens: number;
  readonly output_tokens: number;
}

const FEW: Usage = { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 };

// The orchestrator's message.
export const said = (text: string, usage: Usage = FEW) => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], usage }, parent_tool_use_id: null,
});

export const subAgentSaid = (text: string, usage: Usage = FEW) => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], usage },
  parent_tool_use_id: 'toolu_sub_1', subagent_type: 'general-purpose', agent_id: 'agent-sub-1',
});

export const commandStarted = (id: string, command: string) => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], usage: FEW }, parent_tool_use_id: null,
});

// The orchestrator hands work to a helper agent, which answers only when it is done.
export const agentStarted = (id: string) => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'look' } }], usage: FEW }, parent_tool_use_id: null,
});

// A shell command a helper agent runs.
export const helperCommandStarted = (id: string, command: string) => ({
  ...commandStarted(id, command), parent_tool_use_id: 'toolu_sub_1', subagent_type: 'general-purpose', agent_id: 'agent-sub-1',
});

// The same of a second helper, or of one whose ids the test chooses.
export const commandOfHelper = (callId: string, agentCall: string, agentId: string) => ({
  ...helperCommandStarted(callId, 'npm test'), parent_tool_use_id: agentCall, agent_id: agentId,
});

// The list of live background tasks when it names the helpers: a helper's task_id is the agent_id of its lines.
export const helpersListed = (...ids: readonly string[]) => ({
  type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((task_id) => ({ task_id, task_type: 'local_agent' })),
});

export const taskStarted = (taskId: string, agentCall: string) => ({
  type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: agentCall, is_backgrounded: true, task_type: 'local_agent',
});

export const taskUpdated = (taskId: string) => ({ type: 'system', subtype: 'task_updated', task_id: taskId, patch: { status: 'completed' } });

export const taskNotification = (taskId: string) => ({ type: 'system', subtype: 'task_notification', task_id: taskId, status: 'completed' });

export const commandEnded = (id: string) => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done', is_error: false }] }, parent_tool_use_id: null,
});

export const result = (text: string, modelUsage: Readonly<Record<string, unknown>> = {}) => ({
  type: 'result', subtype: 'success', is_error: false, result: text, modelUsage,
});

export const RETRY = {
  type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 60000, error_status: 529, error: 'overloaded',
};

export const rateLimit = (status: 'allowed' | 'allowed_warning' | 'rejected', resetsInSeconds = 3600) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status, resetsAt: Math.floor(Date.now() / 1000) + resetsInSeconds, rateLimitType: 'five_hour', isUsingOverage: false },
});

// How a turn that the usage limit stopped ends.
export const limitResult = (text: string) => ({ ...result(text), is_error: true, api_error_status: 429 });

export const LIMIT_WAIT = 'Waiting for the usage limit to reset';
// A card in Running may add a note about its start.
export const LIMIT_STATUS = new RegExp(`^${LIMIT_WAIT}( · no origin: .*)?$`);

export const emit = (...lines: readonly unknown[]): readonly unknown[] => lines.map((line) => ({ emit: line }));

// A whole turn that ends with `text` and leaves nothing running, in the order the real program prints it. Every normal
// turn also carries an "allowed" usage-limit event.
export const turnEndingWith = (text: string): readonly unknown[] =>
  emit(sessionState('running'), INIT, rateLimit('allowed'), said(text), result(text), sessionState('idle'));

// The program stays on until the test ends it: the gate is never signalled.
export const STAY = { gate: 'never' };
