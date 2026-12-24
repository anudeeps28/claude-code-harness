// Which command a changed file is listed under when steps overlap: a file may be listed once too often, never
// lost, and looking does not pile up (story 6j2VRfxPc5RRR6W2: AC1). The events are fed to the step recorder
// directly, so what happens between two of them is exact and no timing decides a result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ToolEffect } from '../lib/agents/adapter.js';
import type { AgentEvent } from '../lib/agents/events.js';
import { watchFolder } from '../lib/changed-files.js';
import { createSteps } from '../lib/steps.js';
import { cleanup, git, tempDir } from './helpers.js';
import { RUNNING_AT_CODE, stepProject, stepsFile } from './step-helpers.js';

const effectOf = (tool: string): ToolEffect => (tool === 'Bash' ? { kind: 'shell' } : { kind: 'none' });
const call = (callId: string, tool: string): AgentEvent => ({ kind: 'tool-call', callId, tool, input: { id: callId }, agent: 'orchestrator' });
const result = (callId: string): AgentEvent => ({ kind: 'tool-result', callId, result: 'ok', isError: false, agent: 'orchestrator' });

interface Recorder {
  take(...events: readonly AgentEvent[]): void;
  // Waits until every look at the work folder asked for so far is taken.
  looked(): Promise<void>;
  // Waits until every record so far is saved and gives each tool call's changed files.
  files(): Promise<Record<string, readonly string[]>>;
}

// The recorder of one run, once its first look at the work folder is taken.
async function recorder(project: string): Promise<Recorder> {
  const steps = createSteps(() => {});
  const listener = steps.forRun({ id: 'proj', path: project }, 'F1', effectOf);
  const take = (...events: readonly AgentEvent[]): void => {
    for (const event of events) listener({ ...event, ts: new Date().toISOString(), project: 'proj', fid: 'F1', run: 'run-1' });
  };
  const files = async (): Promise<Record<string, readonly string[]>> => {
    await steps.drain();
    const lines = fs.readFileSync(stepsFile(project), 'utf8').split('\n').filter((line) => line !== '');
    const records = lines.map((line) => JSON.parse(line) as { kind: string; input: { id: string }; files: string[] });
    return Object.fromEntries(records.filter((r) => r.kind === 'tool').map((r) => [r.input.id, r.files]));
  };
  // A message's record is saved only after the looks asked for before it.
  const looked = async (): Promise<void> => {
    take({ kind: 'text', text: 'Looked.', partial: false, agent: 'orchestrator' });
    await steps.drain();
  };
  await looked();
  return { take, looked, files };
}

const put = (folder: string, name: string): void => fs.writeFileSync(path.join(folder, name), `${name}\n`);

test('AC1 a short command that ends during a long one does not take the long command\'s files', async () => {
  const project = stepProject(RUNNING_AT_CODE);
  try {
    const run = await recorder(project);
    run.take(call('build', 'Bash'));
    put(project, 'built-by-long.txt');
    run.take(call('ls', 'Bash'), result('ls'));
    await run.files();
    run.take(result('build'));
    const files = await run.files();
    assert.deepEqual(files['build'], ['built-by-long.txt'], 'the long command lists what it wrote');
    assert.deepEqual(files['ls'], ['built-by-long.txt'], 'listed once too often rather than lost');
  } finally {
    cleanup(project);
  }
});

test('AC1 a command that starts while the folder is still being looked at keeps its files', async () => {
  const project = stepProject(RUNNING_AT_CODE);
  try {
    const run = await recorder(project);
    // The read's look is only queued when the command starts and writes.
    run.take(call('read', 'Read'), result('read'), call('gen', 'Bash'));
    put(project, 'own.txt');
    run.take(result('gen'));
    assert.deepEqual((await run.files())['gen'], ['own.txt']);
  } finally {
    cleanup(project);
  }
});

test('AC1 a change made between two steps is absorbed by a read and not listed under the next command', async () => {
  const project = stepProject(RUNNING_AT_CODE);
  try {
    const run = await recorder(project);
    put(project, 'between.txt');
    run.take(call('read', 'Read'), result('read'));
    await run.files();
    run.take(call('gen', 'Bash'));
    put(project, 'own.txt');
    run.take(result('gen'));
    assert.deepEqual((await run.files())['gen'], ['own.txt']);
  } finally {
    cleanup(project);
  }
});

test('AC1 a hundred answered reads queue one more look, not a hundred', async () => {
  const project = stepProject(null);
  let looks = 0;
  let open = (): void => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  try {
    const watch = watchFolder(async () => {
      looks += 1;
      await gate;
      return project;
    });
    watch.ensure();
    const asked = Array.from({ length: 100 }, () => watch.refresh());
    open();
    await Promise.all(asked);
    await watch.settled();
    assert.ok(looks >= 2 && looks <= 3, `the first look and one for all the reads, the folder was asked for ${looks} times`);
  } finally {
    cleanup(project);
  }
});

test('AC1 a quick first command in a Feature worktree made during the run lists its files', async () => {
  const project = stepProject(RUNNING_AT_CODE);
  const worktree = path.join(tempDir('worker-wt-'), 'proj-f1');
  try {
    const run = await recorder(project);
    run.take(call('move', 'Bash'));
    // The worktree is made while the command runs, after the folder was last looked at.
    await run.looked();
    git(project, ['worktree', 'add', '-q', worktree, '-b', 'feature/F1-live']);
    const state = path.join(project, 'tasks', 'features', 'F1', 'feature-state.md');
    fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('gate-shown: yes', `gate-shown: yes\nfeature-worktree: ${worktree}`));
    run.take(result('move'));
    await run.files();
    run.take(call('quick', 'Bash'));
    put(worktree, 'quick.txt');
    run.take(result('quick'));
    assert.deepEqual((await run.files())['quick'], ['quick.txt']);
  } finally {
    cleanup(project, path.dirname(worktree));
  }
});
