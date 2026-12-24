// POST .../start and GET .../stream with a real worker and the stand-in claude (AC1, AC3, AC5, AC8, AC9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, pathWithoutClaude, repoRoot, request, spawnWorker, spawnWorkerExpectExit, tempDir, tempHome } from './helpers.js';
import { claimFeature, runEvents, runProject, startRig } from './run-helpers.js';
import { requireHook } from './hooks.js';
import type { Rig } from './run-helpers.js';
import { waitFor } from './sse.js';
import { isAlive, recordedLines } from './stub.js';

const script = (name: string) => path.join(repoRoot, 'skills', 'implement', 'bin', name);

// A question as /implement records it: through its own questions.js.
function addQuestion(project: string, id: string, text: string): void {
  const option = (optionId: string, recommended: boolean) => ({
    id: optionId, label: optionId, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'pick', skipIf: 'skip', recommended,
  });
  execFileSync(process.execPath, [script('questions.js'), 'add', '-', '--feature', 'F1', '--root', project], {
    input: JSON.stringify({ id, text, options: [option('red', true), option('blue', false)] }),
    encoding: 'utf8',
  });
}

test('AC1 AC9 events arrive while the run is still on: text, tool call, sub-agent text, refusal', async () => {
  const lines = recordedLines();
  const rig = await startRig({ stub: { go: true, hold: true, lines: lines.slice(0, -1), tail: [lines.at(-1)] } });
  try {
    const { run, record } = await rig.started('proj', 'F1');
    assert.equal(record.ppid, rig.worker.pid, 'the program is the worker\'s own child');
    assert.equal(record.cwd, rig.projects[0], 'it runs in the project folder');
    const client = await rig.stream('proj', 'F1');
    try {
      assert.equal(client.status, 200);
      assert.match(client.contentType, /^text\/event-stream/);
      rig.stub.go();
      await waitFor(() => (runEvents(client).some((e) => e.kind === 'denied') ? true : undefined), 10000, 'the refusal arrives on the stream');
      await waitFor(() => (runEvents(client).some((e) => e.kind === 'text' && String(e.text).startsWith('Steps 1') && e.partial === false) ? true : undefined), 10000, 'the last text arrives');
      const events = runEvents(client);
      assert.ok(isAlive(record.pid), 'the program is still running');
      assert.equal(events.some((e) => e.kind === 'turn-ended' || e.kind === 'ended'), false, 'and its turn is not over');
      const has = (match: (e: Record<string, unknown>) => boolean) => events.some(match);
      assert.ok(has((e) => e.kind === 'text' && e.partial === true), 'text as it is written');
      assert.ok(has((e) => e.kind === 'tool-call' && e.tool === 'Bash'), 'a tool call');
      assert.ok(has((e) => e.kind === 'text' && e.agent === 'general-purpose' && e.text === 'hello from sub'), 'sub-agent text, under its agent');
      assert.ok(has((e) => e.kind === 'denied' && e.tool === 'Bash'), 'the refused command is shown');
      for (const e of events) {
        assert.deepEqual([e.project, e.fid, e.run], ['proj', 'F1', run]);
        assert.ok(Number.isFinite(Date.parse(String(e.ts))), `a time: ${String(e.ts)}`);
      }
      rig.stub.release();
      await waitFor(() => (runEvents(client).some((e) => e.kind === 'turn-ended') ? true : undefined), 10000, 'the end of the turn arrives');
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC1 a new entry in questions.json during a run becomes one question event; an earlier one does not', async () => {
  const project = runProject('proj');
  addQuestion(project, 'old-1', 'Was this asked before the run?');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const { run } = await rig.started('proj', 'F1');
    const client = await rig.stream('proj', 'F1');
    try {
      const questions = () => runEvents(client).filter((e) => e.kind === 'question');
      addQuestion(project, 'pause-1', 'Which colour?');
      await waitFor(() => (questions().length > 0 ? true : undefined), 10000, 'the question arrives on the stream');
      addQuestion(project, 'pause-2', 'Which size?');
      await waitFor(() => (questions().some((e) => String(e.text).includes('Which size?')) ? true : undefined), 10000, 'the second question arrives');
      assert.deepEqual(questions().map((e) => [String(e.text).includes('Which colour?'), e.run, e.agent]), [[true, run, 'orchestrator'], [false, run, 'orchestrator']]);
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC3 a started build gets /implement --resume <fid> and the run id as its session id, never --bare', async () => {
  const rig = await startRig({ stub: { hold: true } });
  try {
    const { run, record } = await rig.started('proj', 'F1');
    assert.equal(record.argv[record.argv.indexOf('--session-id') + 1], run);
    assert.equal(record.script, rig.stub.path, 'claudePath is the program that runs');
    assert.equal(record.argv.includes('--bare'), false);
    assert.ok(record.argv.includes('--forward-subagent-text'));
    const line = await waitFor(() => (rig.stub.stdin(record.pid).includes('\n') ? rig.stub.stdin(record.pid) : undefined), 10000, 'the message arrives');
    assert.equal((JSON.parse(line.split('\n')[0] as string) as { message: { content: string } }).message.content, '/implement --resume F1');
  } finally {
    await rig.dispose();
  }
});

// A shell script named `claude` needs a POSIX shell; on Windows the lookup of the default is not covered here.
test('AC3 with no claudePath the claude found on PATH runs', { skip: process.platform === 'win32' }, async () => {
  const bin = tempDir('worker-bin-');
  const rig = await startRig({ stub: { hold: true } });
  try {
    await rig.worker.stop();
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${rig.stub.path}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(rig.home, 'settings.json'), '{}');
    const worker = await spawnWorker({ home: rig.home, env: { HOME: rig.userHome, PATH: `${bin}${path.delimiter}${pathWithoutClaude()}` } });
    try {
      const reply = await request(worker.port, 'POST', '/api/features/proj/F1/start');
      assert.equal(reply.status, 202, reply.text);
      await waitFor(() => (rig.stub.runs().length === 1 ? true : undefined), 10000, 'the claude on PATH runs');
    } finally {
      await worker.stop();
    }
  } finally {
    await rig.dispose();
    cleanup(bin);
  }
});

// The start is refused with 409, the message matches, and no program was run. Returns the message.
async function assertRefused(rig: Rig, patterns: readonly RegExp[], runsBefore = 0): Promise<string> {
  const reply = await rig.start('proj', 'F1');
  assert.equal(reply.status, 409, reply.text);
  const message = String((reply.json as { error?: unknown } | null)?.error);
  for (const pattern of patterns) assert.match(message, pattern);
  // An absence: a program started wrongly records itself at once; this gives it time to.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(rig.stub.runs().length, runsBefore, 'nothing was started');
  return message;
}

async function refusedRig(options: Parameters<typeof startRig>[0], patterns: readonly RegExp[]): Promise<void> {
  const rig = await startRig(options);
  try {
    await assertRefused(rig, patterns);
  } finally {
    await rig.dispose();
  }
}

// Words that say the run is a terminal session's.
const TERMINAL = /terminal|another session/i;

test('AC8 start refused, with the reason: the plan is not approved', async () => {
  await refusedRig({ projects: { proj: runProject('proj', { F1: { approved: false } }) } }, [/approv/i]);
});

test('AC8 start refused, with the reason: the worker already runs it', async () => {
  const rig = await startRig({ stub: { hold: true } });
  try {
    await rig.started('proj', 'F1');
    const message = await assertRefused(rig, [/already|is running|run is on/i], 1);
    assert.doesNotMatch(message, TERMINAL, 'it is the worker\'s own run, not a terminal\'s');
  } finally {
    await rig.dispose();
  }
});


test('AC8 start refused, with the reason: a terminal session holds the claim', async () => {
  const project = runProject('proj');
  claimFeature(project, 'terminal-session-7');
  await refusedRig({ projects: { proj: project } }, [TERMINAL]);
});

test('AC8 an idle session\'s old claim does not stop a start', async () => {
  const project = runProject('proj');
  claimFeature(project, 'terminal-session-7', '2026-01-01T00:00:00Z');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC8 a just-approved Feature with no claim starts, though `live` already says live', async () => {
  const project = runProject('proj', { F1: { approved: false } });
  const featureState = (...args: string[]) => spawnSync(process.execPath, [script('feature-state.js'), ...args, '--feature', 'F1', '--root', project], { encoding: 'utf8' });
  const approved = featureState('approve', '--tracker-dir', path.join(project, 'no-adapter'));
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(featureState('live').stdout, /^live F1/, 'precondition: the approval itself counts as activity');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC8 start refused, with the reason: allowCommitPush is off', async () => {
  await refusedRig({ settings: { allowCommitPush: false } }, [/allowCommitPush/]);
});

test('AC8 start refused, with the reason: claude is missing', async () => {
  const nowhere = path.join(tempDir('worker-none-'), 'no-such-claude.mjs');
  try {
    await refusedRig({ settings: { claudePath: nowhere } }, [/claude/i, /missing|not found|not installed|does not exist|no such/i]);
  } finally {
    cleanup(path.dirname(nowhere));
  }
});

test('AC8 start refused, with the reason: claude is older than 2.1.302', async () => {
  await refusedRig({ stub: { version: '2.1.301' } }, [/claude/i, /2\.1\.302/]);
});

test('AC8 claude 2.1.302 itself is accepted', async () => {
  const rig = await startRig({ stub: { version: '2.1.302', hold: true } });
  try {
    await rig.started('proj', 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC8 a start is only for a registered project and a known Feature', async () => {
  const rig = await startRig();
  try {
    assert.equal((await rig.start('proj', 'F1')).status, 202, 'companion: the route is there and F1 does start');
    assert.equal((await rig.start('nope', 'F1')).status, 404);
    assert.equal((await rig.start('proj', 'F99')).status, 404);
  } finally {
    await rig.dispose();
  }
});

const CHOSEN = 'made-up-chosen';
const STRAY = 'made-up-stray';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// The key the program received (as a hash) with these settings, in a worker started with both variables set.
async function keyHashWith(settings: Readonly<Record<string, unknown>>): Promise<string | null> {
  const rig = await startRig({ stub: { hold: true }, settings, env: { PERSONS_KEY: CHOSEN, ANTHROPIC_API_KEY: STRAY } });
  try {
    const { record } = await rig.started('proj', 'F1');
    assert.equal(record.argv.some((a) => a.includes(CHOSEN) || a.includes(STRAY)), false, 'a key is never an argument');
    return record.env.keyHash;
  } finally {
    await rig.dispose();
  }
}

test('AC5 api key: with auth apiKeyEnv the program receives the key in the named variable', async () => {
  assert.equal(await keyHashWith({ auth: 'apiKeyEnv', apiKeyEnv: 'PERSONS_KEY' }), sha256(CHOSEN));
});

test('AC5 api key: with auth login, or no auth, it receives none, even when the worker was started with one', async () => {
  assert.equal(await keyHashWith({ auth: 'login' }), null);
  assert.equal(await keyHashWith({}), null);
});

test('AC5 api key: a variable named without choosing auth apiKeyEnv is not used', async () => {
  assert.equal(await keyHashWith({ apiKeyEnv: 'PERSONS_KEY' }), null);
});

test('AC9 both settings are on by default for every project: the run gets both variables, permissions not bypassed', async () => {
  const rig = await startRig({ stub: { hold: true }, projects: { proj: runProject('proj'), other: runProject('other') } });
  try {
    for (const project of ['proj', 'other']) {
      const { record } = await rig.started(project, 'F1');
      assert.equal(record.env.safetyAllow, '1', project);
      assert.equal(record.env.unlistedAccepted, '1', project);
      assert.equal(record.argv.some((a) => /dangerously|bypassPermissions/.test(a)), false);
    }
  } finally {
    await rig.dispose();
  }
});

test('AC9 acceptUnlistedCommands off: the run is started without its variable', async () => {
  // The worker's own environment holds the variable: off must still keep it from the run.
  const rig = await startRig({ stub: { hold: true }, settings: { acceptUnlistedCommands: false }, env: { HARNESS_UNLISTED_COMMANDS_ACCEPTED: '1' } });
  try {
    const { record } = await rig.started('proj', 'F1');
    assert.equal(record.env.unlistedAccepted, null);
    assert.equal(record.env.safetyAllow, '1', 'the other setting is still on');
  } finally {
    await rig.dispose();
  }
});

test('AC9 a setting that is neither true nor false stops the worker at start, naming it', async () => {
  for (const key of ['allowCommitPush', 'acceptUnlistedCommands']) {
    const home = tempHome();
    try {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ [key]: 'yes' }));
      const exited = await spawnWorkerExpectExit({ home });
      assert.equal(exited.code, 1);
      assert.match(exited.stderr, new RegExp(key));
    } finally {
      cleanup(path.dirname(home));
    }
  }
});

test('a failed `feature-state.js live` is logged with its exit code and stderr, and neither is in the answer', async () => {
  const project = runProject('proj');
  claimFeature(project, 'terminal-session-7');
  fs.writeFileSync(path.join(project, '.claude', 'skills', 'implement', 'bin', 'feature-state.js'), "process.stderr.write('boom-7c1'); process.exit(3);\n");
  const rig = await startRig({ projects: { proj: project } });
  try {
    const message = await assertRefused(rig, [/could not tell/i]);
    assert.doesNotMatch(message, /boom-7c1/);
    await waitFor(() => (/exited with code 3: boom-7c1/.test(rig.worker.output().stderr) ? true : undefined), 5000, `stderr: ${rig.worker.output().stderr}`);
  } finally {
    await rig.dispose();
  }
});

test('a questions.json that cannot be understood during a run is warned about once', async () => {
  const project = runProject('proj');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
    fs.writeFileSync(path.join(project, 'tasks', 'features', 'F1', 'questions.json'), '{ not json');
    const warnings = () => rig.worker.output().stderr.split('questions.json is not valid JSON').length - 1;
    await waitFor(() => (warnings() > 0 ? true : undefined), 5000, 'the warning is written');
    // Several more reads of the file happen in this time.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(warnings(), 1);
  } finally {
    await rig.dispose();
  }
});

// Which key variables each program the worker started was given, with these settings.
async function startedWithKeys(settings: Readonly<Record<string, unknown>>) {
  const folder = tempDir('worker-spawnlog-');
  const log = path.join(folder, 'spawn.log');
  const project = runProject('proj');
  claimFeature(project, 'terminal-session-7', '2026-01-01T00:00:00Z');
  execFileSync('git', ['-C', project, 'init', '-q']);
  const env = { PERSONS_KEY: CHOSEN, ANTHROPIC_API_KEY: STRAY, SPAWN_LOG: log, NODE_OPTIONS: requireHook('spawn-log.cjs') };
  const rig = await startRig({ stub: { hold: true }, settings, env, projects: { proj: project } });
  try {
    const { record } = await rig.started('proj', 'F1');
    assert.equal((await request(rig.worker.port, 'GET', '/api/features/proj/F1')).status, 200);
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
      .map((l) => JSON.parse(l) as { program: string; args: string[]; claudeKey: boolean; namedKey: boolean });
    const git = lines.filter((l) => /^git/.test(l.program));
    const script = lines.filter((l) => l.args.includes('feature-state.js'));
    const claude = lines.filter((l) => l.args.includes('claude-stub.mjs'));
    assert.ok(git.length > 0 && script.length > 0 && claude.length > 0, `companion: all three were seen: ${JSON.stringify(lines)}`);
    return { lines, others: lines.filter((l) => !claude.includes(l)), claude, keyHash: record.env.keyHash };
  } finally {
    await rig.dispose();
    cleanup(folder);
  }
}

test('AC5 only claude gets a key, only as ANTHROPIC_API_KEY and only with auth apiKeyEnv', async () => {
  for (const auth of ['login', 'apiKeyEnv']) {
    const seen = await startedWithKeys({ auth, apiKeyEnv: 'PERSONS_KEY' });
    assert.deepEqual(seen.lines.filter((l) => l.namedKey), [], `${auth}: the named variable is passed to no program`);
    assert.deepEqual(seen.others.filter((l) => l.claudeKey), [], `${auth}: git and the scripts get no key`);
    assert.equal(seen.keyHash, auth === 'apiKeyEnv' ? sha256(CHOSEN) : null, auth);
  }
});
