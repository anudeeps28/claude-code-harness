// The Claude Code adapter: the only file that knows the program's arguments, input line and output format
// (worker/docs/claude-cli.md).
import { childEnv } from '../child-env.js';
import { exitOf, runScript, startProcess, trackTree } from '../spawn.js';
import type { Child } from '../spawn.js';
import type { AgentAdapter, AgentRun, AgentStatus, RunRequest, ToolEffect } from './adapter.js';
import { envFor, programOf } from './claude-program.js';
import { endRun, watchExit } from './ending.js';
import type { AgentEvent, EventKind } from './events.js';
import { createTurn } from './turn.js';
import type { Turn, Waits } from './turn.js';

const MIN_VERSION = [2, 1, 302] as const;
const VERSION_TIMEOUT_MS = 15000;
const ORCHESTRATOR = 'orchestrator';
const FLAGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--forward-subagent-text', '--permission-mode', 'auto', '--permission-prompts', 'none',
] as const;

export interface ClaudeEnvOptions {
  readonly apiKey: string | null;
  readonly acceptUnlistedCommands: boolean;
  // Absent is true; false for a run that commits nothing while the person's consent is off.
  readonly allowCommitPush?: boolean;
}

// The environment of a run: the person's own, with an API key only when they chose one, the two variables the harness
// reads and the one that asks for the session state. None of those four is inherited from the worker's own environment.
export function claudeEnv(base: NodeJS.ProcessEnv, options: ClaudeEnvOptions): NodeJS.ProcessEnv {
  const managed = ['SAFETY_ALLOW_GIT_COMMIT_PUSH', 'HARNESS_UNLISTED_COMMANDS_ACCEPTED', 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS'];
  // Windows reads variable names in any case.
  const kept = Object.entries(childEnv(base)).filter(([name]) => !managed.includes(name.toUpperCase()));
  return {
    ...Object.fromEntries(kept),
    ...(options.allowCommitPush === false ? {} : { SAFETY_ALLOW_GIT_COMMIT_PUSH: '1' }),
    // Without it the program never says that it is idle.
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    ...(options.acceptUnlistedCommands ? { HARNESS_UNLISTED_COMMANDS_ACCEPTED: '1' } : {}),
    ...(options.apiKey === null ? {} : { ANTHROPIC_API_KEY: options.apiKey }),
  };
}

function isOldVersion(found: readonly number[]): boolean {
  const at = MIN_VERSION.findIndex((part, i) => found[i] !== part);
  return at !== -1 && (found[at] as number) < (MIN_VERSION[at] as number);
}

async function check(claudePath: string): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const target = programOf(claudePath);
  if (target === null) {
    const where = claudePath === 'claude' ? 'on PATH' : `at ${claudePath}`;
    return { ok: false, reason: `claude was not found ${where}: install Claude Code, or set "claudePath" in settings.json` };
  }
  const env = claudeEnv(process.env, { apiKey: null, acceptUnlistedCommands: false });
  const run = await runScript(target.program, [...target.prefix, '--version'], { env: envFor(target, env), timeoutMs: VERSION_TIMEOUT_MS });
  const version = run.stdout.match(/(\d+)\.(\d+)\.(\d+)/);
  const need = MIN_VERSION.join('.');
  if (run.code !== 0 || version === null) return { ok: false, reason: `claude did not answer --version; ${need} or later is needed` };
  if (isOldVersion(version.slice(1).map(Number))) return { ok: false, reason: `claude ${version[0]} is too old: ${need} or later is needed` };
  return { ok: true };
}

type Json = Readonly<Record<string, unknown>>;

const object = (value: unknown): Json => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const string = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const list = (value: unknown): readonly Json[] => (Array.isArray(value) ? value.map(object) : []);

const SHELL_TOOLS = ['Bash', 'PowerShell'];
const WRITE_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

function effectOf(tool: string, input: unknown): ToolEffect {
  if (SHELL_TOOLS.includes(tool)) return { kind: 'shell' };
  const file = string(object(input)['file_path']) || string(object(input)['notebook_path']);
  return WRITE_TOOLS.includes(tool) && file !== '' ? { kind: 'writes', paths: [file] } : { kind: 'none' };
}

// What a line's sender is called: the orchestrator, or a sub-agent under its type.
interface Sender {
  readonly agent: string;
  readonly agentId?: string;
}

const MAIN: Sender = { agent: ORCHESTRATOR };

// A tool result of text blocks only is their text; anything else is passed on as it is.
function resultOf(content: unknown): unknown {
  const blocks = list(content);
  return blocks.length > 0 && blocks.every((b) => b['type'] === 'text') ? blocks.map((b) => string(b['text'])).join('') : content;
}

function assistantBlock(block: Json): EventKind | null {
  if (block['type'] === 'text') return { kind: 'text', text: string(block['text']), partial: false };
  if (block['type'] === 'thinking' && string(block['thinking']) !== '') return { kind: 'thinking', text: string(block['thinking']), partial: false };
  if (block['type'] !== 'tool_use') return null;
  return { kind: 'tool-call', callId: string(block['id']), tool: string(block['name']), input: block['input'] };
}

function deltaOf(event: Json): EventKind | null {
  if (event['type'] !== 'content_block_delta') return null;
  const delta = object(event['delta']);
  if (delta['type'] === 'text_delta' && string(delta['text']) !== '') return { kind: 'text', text: string(delta['text']), partial: true };
  if (delta['type'] === 'thinking_delta' && string(delta['thinking']) !== '') return { kind: 'thinking', text: string(delta['thinking']), partial: true };
  return null;
}

function toolResults(message: Json): readonly EventKind[] {
  return list(message['content'])
    .filter((block) => block['type'] === 'tool_result')
    .map((block) => ({ kind: 'tool-result', callId: string(block['tool_use_id']), result: resultOf(block['content']), isError: block['is_error'] === true }));
}

// The context a message was sent with; its output is not part of it.
const contextOf = (usage: Json): number =>
  count(usage['input_tokens']) + count(usage['cache_creation_input_tokens']) + count(usage['cache_read_input_tokens']);

// What is remembered of the orchestrator: its model and the counts of its latest message.
function createOrchestrator() {
  let model = '';
  let usage: Json = {};
  return {
    named: (name: string): void => void (model ||= name),
    said: (counts: Json): void => {
      if (contextOf(counts) > 0) usage = counts;
    },
    model: (): string => model,
    context: (): number => contextOf(usage),
    // Its output counts too, as the `usage` event has it.
    spent: (): number => contextOf(usage) + count(usage['output_tokens']),
  };
}

type Orchestrator = ReturnType<typeof createOrchestrator>;

// The context window of the orchestrator's model, else the largest one the result names.
function windowOf(modelUsage: unknown, model: string): number {
  const models = object(modelUsage);
  const own = count(object(models[model])['contextWindow']);
  return own > 0 ? own : Math.max(0, ...Object.values(models).map((m) => count(object(m)['contextWindow'])));
}

// The ways a task's end is told, besides leaving the list of live ones.
const ENDED_STATUSES = ['completed', 'failed', 'killed', 'stopped'];

// Which sub-agents are gone. One that runs beside the orchestrator is listed as a task under its own id, and its call
// has a result at once; one that was never listed ends with that result.
function createHelpers() {
  let startedBy: ReadonlyMap<string, string> = new Map();
  let answered: ReadonlySet<string> = new Set();
  let listed: ReadonlySet<string> = new Set();
  let live: ReadonlySet<string> = new Set();
  let ended: ReadonlySet<string> = new Set();
  const system = (line: Json): void => {
    if (line['subtype'] === 'background_tasks_changed') {
      live = new Set(list(line['tasks']).map((task) => string(task['task_id'])));
      listed = new Set([...listed, ...live]);
      // One that is listed again has been carried on.
      ended = new Set([...ended].filter((id) => !live.has(id)));
    } else if (line['subtype'] === 'task_updated' || line['subtype'] === 'task_notification') {
      const status = string(line['status']) || string(object(line['patch'])['status']);
      if (ENDED_STATUSES.includes(status)) ended = new Set([...ended, string(line['task_id'])]);
    }
  };
  return {
    started: (agentId: string, callId: string): void => void (startedBy = new Map([...startedBy, [agentId, callId]])),
    saw: (line: Json, kinds: readonly EventKind[]): void => {
      if (line['type'] === 'system') system(line);
      const results = kinds.flatMap((kind) => (kind.kind === 'tool-result' ? [kind.callId] : []));
      if (results.length > 0) answered = new Set([...answered, ...results]);
    },
    gone: (agentId: string): boolean => {
      if (ended.has(agentId)) return true;
      return listed.has(agentId) ? !live.has(agentId) : answered.has(startedBy.get(agentId) ?? '');
    },
  };
}

type Helpers = ReturnType<typeof createHelpers>;

// What each line's sender is called, remembering who each sub-agent is.
function createSenders(helpers: Helpers): (line: Json) => Sender {
  let senders: ReadonlyMap<string, Sender> = new Map();
  return (line) => {
    const parent = string(line['parent_tool_use_id']);
    const agentId = string(line['agent_id']);
    if (parent === '') return senders.get(agentId) ?? MAIN;
    const known = senders.get(parent);
    const sender = { agent: string(line['subagent_type']) || known?.agent || 'sub-agent', agentId: agentId || known?.agentId || parent };
    senders = new Map([...senders, [parent, sender], [sender.agentId, sender]]);
    helpers.started(sender.agentId, parent);
    return sender;
  };
}

// Turns the program's output lines into common events.
function createTranslator(orchestrator: Orchestrator, helpers: Helpers): (line: Json) => readonly AgentEvent[] {
  const senderOf = createSenders(helpers);
  let started = false;

  const assistant = (line: Json, sender: Sender): readonly EventKind[] => {
    const message = object(line['message']);
    if (sender === MAIN) orchestrator.said(object(message['usage']));
    return list(message['content']).flatMap((block) => assistantBlock(block) ?? []);
  };

  const turnEnd = (line: Json): readonly EventKind[] => {
    const window = windowOf(line['modelUsage'], orchestrator.model());
    const tokens = orchestrator.spent();
    const usage: readonly EventKind[] = tokens > 0 && window > 0 ? [{ kind: 'usage', tokens, window }] : [];
    return [...usage, { kind: 'turn-ended', text: string(line['result']) || string(line['subtype']) }];
  };

  const system = (line: Json): readonly EventKind[] => {
    if (line['subtype'] === 'permission_denied') {
      return [{ kind: 'denied', tool: string(line['tool_name']), reason: string(line['message']) || string(line['decision_reason']) }];
    }
    if (line['subtype'] !== 'init' || started) return [];
    started = true;
    orchestrator.named(string(line['model']));
    return [{ kind: 'started' }];
  };

  const kindsOf = (line: Json, sender: Sender): readonly EventKind[] => {
    if (line['type'] === 'system') return system(line);
    if (line['type'] === 'stream_event') return [deltaOf(object(line['event']))].flatMap((kind) => kind ?? []);
    if (line['type'] === 'assistant') return assistant(line, sender);
    if (line['type'] === 'user') return toolResults(object(line['message']));
    return line['type'] === 'result' ? turnEnd(line) : [];
  };

  return (line) => {
    const sender = senderOf(line);
    const kinds = kindsOf(line, sender);
    helpers.saw(line, kinds);
    return kinds.map((kind) => ({ ...kind, ...sender }));
  };
}

function parseLine(text: string): Json {
  try {
    return object(JSON.parse(text));
  } catch {
    // A line that is not JSON is not part of the format.
    return {};
  }
}

// Calls `onLine` for each whole line of the program's output.
function readLines(child: Child, onLine: (line: string) => void): void {
  let pending = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    const parts = (pending + chunk).split('\n');
    pending = parts.pop() ?? '';
    for (const part of parts) if (part.trim() !== '') onLine(part);
  });
}

const inputLine = (text: string): string =>
  `${JSON.stringify({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null })}\n`;

// The background work that reports back by itself and is waited for however long it takes.
const AGENT_TASKS = ['local_agent', 'local_workflow'];
// A shell command left running: the only other background work that excuses silence.
const SHELL_TASK = 'local_bash';
const DEFAULT_WAITS: Waits = { shellMs: 30 * 60 * 1000, quietMs: 60 * 1000 };
// The status of a request the usage limit refused.
const LIMIT_ERROR = 429;

// The usage limit, as the events and the results of a run tell of it.
function createLimit(turn: Turn) {
  // When the limit that refused a request resets (ms), as the program last said.
  let resetsAt: number | null = null;
  return {
    event: (info: Json): void => {
      if (info['status'] !== 'rejected') return;
      resetsAt = count(info['resetsAt']) * 1000 || null;
      turn.limited(resetsAt);
    },
    result: (line: Json): void => {
      if (line['is_error'] !== true) {
        resetsAt = null;
        turn.unlimited();
      } else if (line['api_error_status'] === LIMIT_ERROR) turn.limited(resetsAt);
    },
  };
}

// Tells the turn what each line says of it (docs/claude-cli.md). The line has been translated by then.
function createFacts(turn: Turn, orchestrator: Orchestrator): (line: Json) => void {
  const limit = createLimit(turn);
  let window = 0;
  const counted = (): void => {
    const tokens = orchestrator.context();
    if (tokens > 0 && window > 0) turn.context(tokens, window);
  };

  const system = (line: Json): void => {
    if (line['subtype'] === 'init') turn.started();
    else if (line['subtype'] === 'session_state_changed') turn.idle(line['state'] === 'idle');
    else if (line['subtype'] === 'api_retry') turn.retry(Date.now() + count(line['retry_delay_ms']));
    else if (line['subtype'] === 'background_tasks_changed') {
      const types = list(line['tasks']).map((task) => string(task['task_type']));
      turn.background(types.length, types.some((type) => AGENT_TASKS.includes(type)), types.includes(SHELL_TASK));
    }
  };

  const message = (line: Json): void => {
    const body = object(line['message']);
    turn.working(line['type'] === 'user' || list(body['content']).some((block) => block['type'] === 'tool_use'));
    counted();
  };

  return (line) => {
    if (line['type'] === 'system') system(line);
    else if (line['type'] === 'rate_limit_event') limit.event(object(line['rate_limit_info']));
    else if (line['type'] === 'assistant' || line['type'] === 'user') message(line);
    else if (line['type'] === 'stream_event') turn.working(false);
    else if (line['type'] === 'result') {
      window = windowOf(line['modelUsage'], orchestrator.model()) || window;
      counted();
      limit.result(line);
      turn.ended();
    }
  };
}

function start(claudePath: string, waits: Waits, request: RunRequest, onEvent: Listener, onStatus: (status: AgentStatus) => void): AgentRun {
  const target = programOf(claudePath);
  if (target === null) throw new Error('claude was not found');
  const session = [request.resume ? '--resume' : '--session-id', request.sessionId];
  const before = Date.now();
  const child = startProcess(target.program, [...target.prefix, ...FLAGS, ...session], { cwd: request.cwd, env: envFor(target, request.env) });
  const pid = child.pid;
  if (pid === undefined) {
    // No process: the reason arrives as an 'error' event, and no event of a run is reported.
    child.on('error', (error) => console.warn(`claude could not be started: ${error.message}`));
    throw new Error('claude could not be started');
  }
  const tree = trackTree(pid, exitOf(child), before);
  const orchestrator = createOrchestrator();
  const helpers = createHelpers();
  const translate = createTranslator(orchestrator, helpers);
  const turn = createTurn({ waits, close: () => void child.stdin?.end(), onStatus });
  const read = createFacts(turn, orchestrator);
  readLines(child, (text) => {
    const line = parseLine(text);
    const events = translate(line);
    // Before the events are out: at a turn's end the caller asks to finish, and the list must be the current one.
    read(line);
    events.forEach(onEvent);
    turn.report();
  });
  const outcome = watchExit(child, (reason) => onEvent({ kind: 'ended', reason, agent: ORCHESTRATOR }));
  // A program that has gone closes its input; the exit is what reports it.
  child.stdin?.on('error', () => undefined);
  return {
    pid,
    send: (text) => void child.stdin?.write(inputLine(text)),
    finish: turn.finish,
    helperGone: helpers.gone,
    end: () => endRun(pid, outcome, tree),
  };
}

type Listener = (event: AgentEvent) => void;

export type { Waits };

export function claudeAdapter(options: { readonly claudePath: string; readonly waits?: Waits }): AgentAdapter {
  return {
    check: () => check(options.claudePath),
    start: (request, onEvent, onStatus = () => undefined) =>
      start(options.claudePath, options.waits ?? DEFAULT_WAITS, request, onEvent, onStatus),
    effectOf,
  };
}
