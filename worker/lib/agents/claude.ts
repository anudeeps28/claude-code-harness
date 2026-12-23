// The Claude Code adapter: the only file that knows the program's arguments, input line and output format
// (worker/docs/claude-cli.md).
import fs from 'node:fs';
import path from 'node:path';
import { childEnv } from '../child-env.js';
import { findOnPath } from '../git.js';
import { hasExited, runScript, startProcess, trackTree } from '../spawn.js';
import type { Child, Tree } from '../spawn.js';
import type { AgentAdapter, AgentRun, RunRequest, ToolEffect } from './adapter.js';
import type { AgentEvent, EventKind } from './events.js';

const MIN_VERSION = [2, 1, 302] as const;
const VERSION_TIMEOUT_MS = 15000;
// After the program exits, its output gets this long to close before the run is reported ended anyway.
const CLOSE_WAIT_MS = 2000;
const STDERR_TAIL = 500;
// How long an ended run is waited for.
const END_WAIT_MS = CLOSE_WAIT_MS + 3000;
const ORCHESTRATOR = 'orchestrator';
const FLAGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--forward-subagent-text', '--permission-mode', 'auto', '--permission-prompts', 'none',
] as const;

export interface ClaudeEnvOptions {
  readonly apiKey: string | null;
  readonly acceptUnlistedCommands: boolean;
}

// The environment of a run: the person's own, with an API key only when they chose one, and the two variables the
// harness reads. Those three are never inherited from the worker's own environment.
export function claudeEnv(base: NodeJS.ProcessEnv, options: ClaudeEnvOptions): NodeJS.ProcessEnv {
  const managed = ['SAFETY_ALLOW_GIT_COMMIT_PUSH', 'HARNESS_UNLISTED_COMMANDS_ACCEPTED'];
  // Windows reads variable names in any case.
  const kept = Object.entries(childEnv(base)).filter(([name]) => !managed.includes(name.toUpperCase()));
  return {
    ...Object.fromEntries(kept),
    SAFETY_ALLOW_GIT_COMMIT_PUSH: '1',
    ...(options.acceptUnlistedCommands ? { HARNESS_UNLISTED_COMMANDS_ACCEPTED: '1' } : {}),
    ...(options.apiKey === null ? {} : { ANTHROPIC_API_KEY: options.apiKey }),
  };
}

interface Program {
  readonly program: string;
  readonly prefix: readonly string[];
}

const isFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// npm installs a .cmd file on Windows, which only a shell can start: the program it points to is run instead.
function unwrapShim(shim: string): string | null {
  const targets = [...fs.readFileSync(shim, 'utf8').matchAll(/"%~?dp0%?\\?([^"]+\.(?:exe|js|mjs|cjs))"/gi)];
  const last = targets[targets.length - 1]?.[1];
  return last === undefined ? null : path.join(path.dirname(shim), ...last.split('\\'));
}

// `claudePath` is an absolute path, or the bare name `claude` for the one on PATH.
function programOf(claudePath: string): Program | null {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const found = claudePath === 'claude' ? findOnPath(names, process.env.PATH ?? '') : claudePath;
  if (found === null || !path.isAbsolute(found) || !isFile(found)) return null;
  const file = /\.(cmd|bat)$/i.test(found) ? unwrapShim(found) : found;
  if (file === null || !isFile(file)) return null;
  return /\.[cm]?js$/i.test(file) ? { program: process.execPath, prefix: [file] } : { program: file, prefix: [] };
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
  const run = await runScript(target.program, [...target.prefix, '--version'], { env, timeoutMs: VERSION_TIMEOUT_MS });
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

const tokensOf = (usage: Json): number =>
  count(usage['input_tokens']) + count(usage['cache_creation_input_tokens']) + count(usage['cache_read_input_tokens']) + count(usage['output_tokens']);

// The context window of the orchestrator's model, else the largest one the result names.
function windowOf(modelUsage: unknown, model: string): number {
  const models = object(modelUsage);
  const own = count(object(models[model])['contextWindow']);
  return own > 0 ? own : Math.max(0, ...Object.values(models).map((m) => count(object(m)['contextWindow'])));
}

// What each line's sender is called, remembering who each sub-agent is.
function createSenders(): (line: Json) => Sender {
  let senders: ReadonlyMap<string, Sender> = new Map();
  return (line) => {
    const parent = string(line['parent_tool_use_id']);
    const agentId = string(line['agent_id']);
    if (parent === '') return senders.get(agentId) ?? MAIN;
    const known = senders.get(parent);
    const sender = { agent: string(line['subagent_type']) || known?.agent || 'sub-agent', agentId: agentId || known?.agentId || parent };
    senders = new Map([...senders, [parent, sender], [sender.agentId, sender]]);
    return sender;
  };
}

// Turns the program's output lines into common events. It remembers the orchestrator's model and its last token count.
function createTranslator(): (line: Json) => readonly AgentEvent[] {
  const senderOf = createSenders();
  let model = '';
  let tokens = 0;
  let started = false;

  const assistant = (line: Json, sender: Sender): readonly EventKind[] => {
    const message = object(line['message']);
    if (sender === MAIN) tokens = tokensOf(object(message['usage'])) || tokens;
    return list(message['content']).flatMap((block) => assistantBlock(block) ?? []);
  };

  const turnEnd = (line: Json): readonly EventKind[] => {
    const window = windowOf(line['modelUsage'], model);
    const usage: readonly EventKind[] = tokens > 0 && window > 0 ? [{ kind: 'usage', tokens, window }] : [];
    return [...usage, { kind: 'turn-ended', text: string(line['result']) || string(line['subtype']) }];
  };

  const system = (line: Json): readonly EventKind[] => {
    if (line['subtype'] === 'permission_denied') {
      return [{ kind: 'denied', tool: string(line['tool_name']), reason: string(line['message']) || string(line['decision_reason']) }];
    }
    if (line['subtype'] !== 'init' || started) return [];
    started = true;
    model = string(line['model']);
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
    return kindsOf(line, sender).map((kind) => ({ ...kind, ...sender }));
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
const DEFAULT_WAITS: Waits = { shellMs: 30 * 60 * 1000, quietMs: 60 * 1000 };

interface Input {
  read(line: Json): void;
  finish(over?: boolean): void;
}

// Decides when stdin is closed. Once it is, the program waits for background work for a limited time only and then
// stops it, so it stays open while the last `background_tasks_changed` line names any (docs/claude-cli.md).
function createInput(stdin: Child['stdin'], waits: Waits): Input {
  let tasks: readonly string[] = [];
  let turnOver = false;
  let finishing = false;
  let shellMs = waits.shellMs;
  let timer: NodeJS.Timeout | undefined;
  const close = (): void => void stdin?.end();
  const closeAfter = (ms: number): void => {
    timer = setTimeout(close, ms);
    timer.unref();
  };
  // `changed`: the list has just changed, so a turn may be about to report it.
  const decide = (changed: boolean): void => {
    clearTimeout(timer);
    if (!finishing || !turnOver || tasks.some((type) => AGENT_TASKS.includes(type))) return;
    if (tasks.length > 0) closeAfter(shellMs);
    else if (changed) closeAfter(waits.quietMs);
    else close();
  };
  return {
    read: (line) => {
      if (line['type'] === 'result') {
        turnOver = true;
        // For a caller that asked before the turn was over.
        decide(false);
      }
      if (line['type'] !== 'system') return;
      if (line['subtype'] === 'init') {
        // A turn after an earlier one: its own end asks again. A finish asked before the first turn stands.
        if (turnOver) finishing = false;
        turnOver = false;
        clearTimeout(timer);
      } else if (line['subtype'] === 'background_tasks_changed') {
        tasks = list(line['tasks']).map((task) => string(task['task_type']));
        decide(true);
      }
    },
    finish: (over) => {
      shellMs = over === true ? waits.quietMs : waits.shellMs;
      finishing = true;
      decide(false);
    },
  };
}

// True when `done` settles within `ms`.
async function settlesWithin(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const settled = await Promise.race([done.then(() => true), late]);
  clearTimeout(timer);
  return settled;
}

async function endRun(pid: number, outcome: Outcome, tree: Tree): Promise<string | null> {
  if (!outcome.exited()) outcome.stop();
  const failed = await tree.end();
  if (failed !== null) return `claude (process ${pid}) could not be ended: ${failed}`;
  return (await settlesWithin(outcome.done, END_WAIT_MS)) ? null : `claude (process ${pid}) has not exited`;
}

interface Outcome {
  // Settles once the `ended` event has been reported.
  readonly done: Promise<void>;
  exited(): boolean;
  stop(): void;
}

// Reports `ended` once, after the output is closed.
function watchExit(child: Child, onEnded: (reason: string) => void): Outcome {
  let stopped = false;
  let exited = false;
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-STDERR_TAIL)));
  const done = new Promise<void>((resolve) => {
    let reported = false;
    const report = (code: number | null) => {
      if (reported) return;
      reported = true;
      const failed = `claude exited with ${code === null ? 'a signal' : `code ${code}`}${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`;
      onEnded(stopped ? 'stopped' : code === 0 ? 'finished' : failed);
      resolve();
    };
    child.on('error', (error) => {
      stderr = error.message;
      report(null);
    });
    child.on('exit', (code) => {
      exited = true;
      setTimeout(() => report(code), CLOSE_WAIT_MS).unref();
    });
    child.on('close', (code) => report(code));
  });
  return { done, exited: () => exited, stop: () => (stopped = true) };
}

function start(claudePath: string, waits: Waits, request: RunRequest, onEvent: (event: AgentEvent) => void): AgentRun {
  const target = programOf(claudePath);
  if (target === null) throw new Error('claude was not found');
  const session = [request.resume ? '--resume' : '--session-id', request.sessionId];
  const child = startProcess(target.program, [...target.prefix, ...FLAGS, ...session], { cwd: request.cwd, env: request.env });
  const pid = child.pid;
  if (pid === undefined) {
    // No process: the reason arrives as an 'error' event, and no event of a run is reported.
    child.on('error', (error) => console.warn(`claude could not be started: ${error.message}`));
    throw new Error('claude could not be started');
  }
  const tree = trackTree(pid, () => hasExited(child));
  const translate = createTranslator();
  const input = createInput(child.stdin, waits);
  readLines(child, (text) => {
    const line = parseLine(text);
    // Before the events: at a turn's end the caller asks to finish, and the list must be the current one.
    input.read(line);
    translate(line).forEach(onEvent);
  });
  const outcome = watchExit(child, (reason) => onEvent({ kind: 'ended', reason, agent: ORCHESTRATOR }));
  // A program that has gone closes its input; the exit is what reports it.
  child.stdin?.on('error', () => undefined);
  return {
    pid,
    send: (text) => void child.stdin?.write(inputLine(text)),
    finish: input.finish,
    end: () => endRun(pid, outcome, tree),
  };
}

// How long the input stays open after the last turn when what is left is not a sub-agent.
export interface Waits {
  // Only shell commands are still running.
  readonly shellMs: number;
  // The last background task ended and no new turn has begun.
  readonly quietMs: number;
}

export function claudeAdapter(options: { readonly claudePath: string; readonly waits?: Waits }): AgentAdapter {
  return {
    check: () => check(options.claudePath),
    start: (request, onEvent) => start(options.claudePath, options.waits ?? DEFAULT_WAITS, request, onEvent),
    effectOf,
  };
}
