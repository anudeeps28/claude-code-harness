// The agent-adapter boundary and the Claude Code adapter (AC2, AC3, AC6). The program is always the stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claudeAdapter } from '../lib/agents/claude.js';
import type { AgentEvent } from '../lib/agents/events.js';
import { cleanup, pathWithoutClaude, tempDir, workerDir } from './helpers.js';
import { waitFor } from './sse.js';
import { makeStub, recordedLines } from './stub.js';
import type { Stub, StubRun } from './stub.js';

const SESSION = '11111111-2222-4333-8444-555555555555';

interface Finished {
  readonly events: readonly AgentEvent[];
  readonly record: StubRun;
  readonly stdin: string;
  readonly cwd: string;
}

// One whole run through the adapter's own interface: one message, then no more, until the `ended` event.
async function runOnce(stub: Stub, prompt: string, resume = false): Promise<Finished> {
  const cwd = tempDir('worker-adapter-');
  const events: AgentEvent[] = [];
  const env = { ...process.env, PATH: pathWithoutClaude() };
  const run = claudeAdapter({ claudePath: stub.path }).start({ cwd, sessionId: SESSION, resume, env }, (e) => events.push(e));
  try {
    run.send(prompt);
    run.finish();
    await waitFor(() => (events.some((e) => e.kind === 'ended') ? true : undefined), 10000, 'the run reports ended');
    const record = stub.runs().find((r) => r.pid === run.pid);
    assert.ok(record, 'the program the adapter names by pid is the one that ran');
    return { events, record, stdin: stub.stdin(run.pid), cwd };
  } finally {
    await run.end();
    cleanup(cwd);
  }
}

// The value after a flag, or null when the flag is absent.
function valueOf(argv: readonly string[], flag: string): string | null {
  const at = argv.indexOf(flag);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

function assertFlags(record: StubRun, stub: Stub): void {
  const { argv } = record;
  assert.ok(argv.includes('-p') || argv.includes('--print'), `-p: ${argv.join(' ')}`);
  assert.equal(valueOf(argv, '--input-format'), 'stream-json');
  assert.equal(valueOf(argv, '--output-format'), 'stream-json');
  for (const flag of ['--verbose', '--include-partial-messages', '--forward-subagent-text']) assert.ok(argv.includes(flag), `${flag}: ${argv.join(' ')}`);
  assert.equal(valueOf(argv, '--permission-mode'), 'auto');
  assert.equal(valueOf(argv, '--permission-prompts'), 'none');
  for (const banned of ['--bare', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', 'bypassPermissions']) {
    assert.equal(argv.some((a) => a.includes(banned)), false, `${banned} is never passed: ${argv.join(' ')}`);
  }
  assert.equal(record.script, stub.path, 'the installed program is the one that ran');
}

test('AC3 argv of a start: every flag, the session id, never --bare, in the given folder', async () => {
  const stub = makeStub({ lines: recordedLines() });
  try {
    const { record, cwd } = await runOnce(stub, 'hello');
    assertFlags(record, stub);
    assert.equal(valueOf(record.argv, '--session-id'), SESSION);
    assert.equal(record.argv.includes('--resume'), false);
    assert.equal(record.cwd, cwd);
  } finally {
    stub.dispose();
  }
});

test('AC3 argv of a resume: --resume <session id> with the same flags', async () => {
  const stub = makeStub({ lines: recordedLines() });
  try {
    const { record } = await runOnce(stub, 'hello', true);
    assertFlags(record, stub);
    assert.equal(valueOf(record.argv, '--resume'), SESSION);
    assert.equal(record.argv.includes('--session-id'), false);
  } finally {
    stub.dispose();
  }
});

// A line the recorded run could not produce (its thinking text is empty), written by hand in the program's format.
const HAND_WRITTEN = [
  { type: 'assistant', session_id: SESSION, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Weighing the two colours.', signature: 'removed' }] } },
];

// The fields each kind has in the README, besides kind, agent and agentId.
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  started: [], text: ['text', 'partial'], thinking: ['text', 'partial'], 'tool-call': ['callId', 'tool', 'input'],
  'tool-result': ['callId', 'result', 'isError'], question: ['text'], denied: ['tool', 'reason'], 'turn-ended': ['text'],
  usage: ['tokens', 'window'], ended: ['reason'],
};

test('AC2 recorded lines become common events', async () => {
  const lines = recordedLines();
  const stub = makeStub({ lines: [...lines.slice(0, -1), ...HAND_WRITTEN, lines.at(-1)] });
  try {
    const { events } = await runOnce(stub, 'hello');
    const all = events as ReadonlyArray<AgentEvent & Record<string, unknown>>;
    const seen = JSON.stringify(all.map((e) => `${e.agent}:${e.kind}`));
    const one = (kind: string, match: (e: Record<string, unknown>) => boolean, what: string) => {
      const found = all.find((e) => e.kind === kind && match(e));
      assert.ok(found, `${what}; got ${seen}`);
      return found;
    };
    assert.equal(all[0]?.kind, 'started', seen);
    assert.equal(all.at(-1)?.kind, 'ended', seen);
    one('text', (e) => e.partial === true && e.agent === 'orchestrator' && String(e.text).startsWith('Steps'), 'a partial text');
    one('text', (e) => e.partial === false && e.agent === 'orchestrator' && String(e.text).startsWith('Steps 1'), 'the full text');
    const sub = one('text', (e) => e.text === 'hello from sub' && e.agent === 'general-purpose', 'the sub-agent\'s text under its type');
    assert.ok(typeof sub.agentId === 'string' && sub.agentId !== '', 'a sub-agent event names its agent id');
    const call = one('tool-call', (e) => e.tool === 'Bash' && JSON.stringify(e.input).includes('echo hi'), 'the Bash call');
    assert.deepEqual(call.input, { command: 'echo hi', description: 'Print hi' });
    one('tool-result', (e) => e.callId === call.callId && e.result === 'hi' && e.isError === false, 'its result');
    one('denied', (e) => e.tool === 'Bash' && /denied/i.test(String(e.reason)), 'the refused command');
    one('thinking', (e) => e.text === 'Weighing the two colours.', 'the thinking');
    one('usage', (e) => typeof e.tokens === 'number' && e.tokens > 0 && e.window === 1000000, 'tokens and context window');
    one('turn-ended', (e) => String(e.text).startsWith('Steps 1'), 'the end of the turn');
    for (const event of all) {
      const allowed = ['kind', 'agent', 'agentId', ...(FIELDS[event.kind] ?? [])];
      assert.ok(event.kind in FIELDS, `unknown kind ${event.kind}`);
      assert.deepEqual(Object.keys(event).filter((k) => !allowed.includes(k)), [], `${event.kind} carries no other field, under Claude's name or any`);
    }
  } finally {
    stub.dispose();
  }
});

// Claude's own names; only agents/claude.ts may hold them.
const CLAUDE_NAMES = ['parent_tool_use_id', 'tool_use', 'stream_event', '--output-format'] as const;

function namesUnder(dir: string): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, readonly string[]>();
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) {
        const text = fs.readFileSync(full, 'utf8');
        found.set(path.relative(dir, full).split(path.sep).join('/'), CLAUDE_NAMES.filter((n) => text.includes(n)));
      }
    }
  };
  walk(dir);
  return found;
}

const offenders = (dir: string) => [...namesUnder(dir)].filter(([name, held]) => name !== 'agents/claude.ts' && held.length > 0).map(([name]) => name);

test('AC2 only agents/claude.ts knows the format', () => {
  const planted = tempDir('worker-format-');
  try {
    fs.mkdirSync(path.join(planted, 'agents'));
    fs.writeFileSync(path.join(planted, 'runs.ts'), 'const parent = line.parent_tool_use_id;\n');
    fs.writeFileSync(path.join(planted, 'agents', 'claude.ts'), 'const flag = "--output-format";\n');
    assert.deepEqual(offenders(planted), ['runs.ts'], 'the scan catches a planted offender and allows the adapter');
  } finally {
    cleanup(planted);
  }
  const libDir = path.join(workerDir, 'lib');
  const files = namesUnder(libDir);
  assert.ok(files.has('server.ts') && files.has('agents/claude.ts'), `scanned: ${[...files.keys()].join(', ')}`);
  assert.deepEqual(files.get('agents/claude.ts'), [...CLAUDE_NAMES], 'companion: the names are really in the adapter');
  assert.deepEqual(offenders(libDir), []);
});

function documentText(): string {
  const file = path.join(workerDir, 'docs', 'claude-cli.md');
  assert.ok(fs.existsSync(file), 'worker/docs/claude-cli.md exists');
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

test('AC6 the documented stdin line is what claude receives, byte for byte', async () => {
  const documented = documentText().split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{"type":"user"') && l.includes('<text>'));
  assert.equal(documented.length, 1, 'the document holds one stdin line, with <text> for the message');
  const prompt = 'say "hi"\nthen a \\ backslash';
  const stub = makeStub({ lines: recordedLines() });
  try {
    const { stdin } = await runOnce(stub, prompt);
    const expected = `${(documented[0] as string).replace('<text>', () => JSON.stringify(prompt).slice(1, -1))}\n`;
    assert.equal(stdin, expected);
  } finally {
    stub.dispose();
  }
});

// The finding: on that date the article says `claude -p` draws from the subscription limits.
const statesBilling = (text: string): boolean =>
  text.split(/\n\s*\n/).some((paragraph) => {
    const p = paragraph.replace(/\s+/g, ' ');
    return p.includes('2026-12-22') && p.includes('15036540') && /`?claude -p`?( runs?)? (still )?draws? from the (person's |user's )?subscription('s)? (usage )?limits/i.test(p);
  });

test('AC6 the billing finding is dated', () => {
  assert.equal(statesBilling('As of 2026-12-22, support article 15036540: `claude -p` still draws from the subscription limits.'), true);
  assert.equal(statesBilling('As of 2026-12-22, support article 15036540: `claude -p` no longer draws from the subscription limits.'), false, 'the check can fail');
  assert.equal(statesBilling('Support article 15036540: `claude -p` still draws from the subscription limits.'), false, 'an undated finding is refused');
  assert.equal(statesBilling(documentText()), true, 'the document states the finding with its date and source');
});

// The lines of a turn that leaves a background task running, and of the turn the task's end brings.
const INIT = { type: 'system', subtype: 'init', model: 'claude-haiku-5-5' };
const RESULT = { type: 'result', subtype: 'success', result: 'launched' };
const tasks = (...types: readonly string[]) => ({
  type: 'system',
  subtype: 'background_tasks_changed',
  tasks: types.map((type, at) => ({ task_id: `t${at}`, task_type: type })),
});

const FAST = { shellMs: 300, quietMs: 300 };

// A run as the worker drives it: one message, and finish() at the end of every turn.
function drive(stub: Stub, waits = FAST) {
  const cwd = tempDir('worker-adapter-');
  const events: AgentEvent[] = [];
  const env = { ...process.env, PATH: pathWithoutClaude() };
  const run = claudeAdapter({ claudePath: stub.path, waits }).start({ cwd, sessionId: SESSION, resume: false, env }, (e) => {
    events.push(e);
    if (e.kind === 'turn-ended') run.finish();
  });
  run.send('hello');
  const seen = (kind: string, times = 1) =>
    waitFor(() => (events.filter((e) => e.kind === kind).length >= times ? true : undefined), 10000, `${kind} x${times}`);
  return {
    run,
    events,
    seen,
    done: async () => {
      await run.end();
      cleanup(cwd);
      stub.dispose();
    },
  };
}

// An absence: time for a close that must not happen (longer than FAST's waits) to happen.
const settle = () => new Promise((resolve) => setTimeout(resolve, 900));

test('a turn that ends while a background agent runs does not close the input; the run ends after the last turn', async () => {
  const stub = makeStub({ lines: [INIT, tasks('local_agent'), RESULT], hold: true, tail: [tasks(), INIT, RESULT] });
  const { run, events, seen, done } = drive(stub);
  try {
    await seen('turn-ended');
    await settle();
    assert.equal(stub.inputClosed(run.pid), false, 'the input is still open while the agent runs');
    stub.release();
    await seen('ended');
    assert.equal(stub.inputClosed(run.pid), true);
    assert.deepEqual(events.at(-1), { kind: 'ended', reason: 'finished', agent: 'orchestrator' });
  } finally {
    await done();
  }
});

test('only a shell command left running: the input is closed after the shell wait, so the run ends by itself', async () => {
  const stub = makeStub({ lines: [INIT, tasks('local_bash'), RESULT] });
  // Far longer than the check below takes, even on a machine that stalls.
  const { run, seen, done } = drive(stub, { ...FAST, shellMs: 5000 });
  try {
    await seen('turn-ended');
    // An absence: time for a close at once to reach the program.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(stub.inputClosed(run.pid), false, 'not at once: the command may still report');
    await seen('ended');
    assert.equal(stub.inputClosed(run.pid), true);
  } finally {
    await done();
  }
});

test('the last background task ends and no turn follows: the run still ends by itself', async () => {
  const stub = makeStub({ lines: [INIT, tasks('local_agent'), RESULT], hold: true, tail: [tasks()] });
  const { run, seen, done } = drive(stub);
  try {
    await seen('turn-ended');
    stub.release();
    await seen('ended');
    assert.equal(stub.inputClosed(run.pid), true);
  } finally {
    await done();
  }
});

// The file npm installs on Windows: it names node.exe first and the script last.
test('a .cmd claudePath runs the script its last line points to, not the node.exe it names first', async () => {
  const stub = makeStub({ lines: recordedLines() });
  const shim = path.join(stub.dir, 'claude.cmd');
  fs.writeFileSync(
    shim,
    ['@ECHO off', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')',
      '"%_prog%"  "%dp0%\\claude-stub.mjs" %*', ''].join('\r\n'),
  );
  // Present, so that a first-match rule would pick it and fail.
  fs.writeFileSync(path.join(stub.dir, 'node.exe'), 'not a program');
  try {
    assert.deepEqual(await claudeAdapter({ claudePath: shim }).check(), { ok: true });
  } finally {
    stub.dispose();
  }
});
