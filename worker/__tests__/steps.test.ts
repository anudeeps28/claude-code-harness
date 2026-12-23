// The step history: what a run leaves in steps.jsonl and how a client reads it (story 6j2VRfxPc5RRR6W2: AC1, AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, request, tempDir } from './helpers.js';
import { startRig, writeFeature } from './run-helpers.js';
import { waitFor } from './sse.js';
import { answers, calls, DONE, INIT, page, RUNNING_AT_CODE, savedRecords, savedUpTo, says, stepFrames, stepProject, stepsFile, SUB, thinks } from './step-helpers.js';
import type { Line } from './step-helpers.js';

const FIELDS = ['agent', 'agentId', 'files', 'input', 'isError', 'kind', 'ms', 'n', 'result', 'run', 'step', 'story', 'thinking', 'tool', 'trimmed', 'ts', 'v'];
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
// The command's length, which `ms` has to say: timing is what is checked.
const COMMAND = { pause: 5000 };

// The record without its two times, which are checked on their own; paths with "/".
function timeless(record: Line): Line {
  const { ts, ms, files, ...rest } = record;
  const named = Array.isArray(files) ? files.map((file) => String(file).split('\\').join('/')).sort() : files;
  return { ...rest, files: named };
}

test('AC1 one record per step, every field: a shell command, an edit, a failed read, a sub-agent, thinking and a call with no answer', async () => {
  const project = stepProject(RUNNING_AT_CODE);
  // The run works in the Feature worktree: a build starts only while the project folder itself is clean.
  const worktree = path.join(tempDir('worker-wt-'), 'proj-f1');
  git(project, ['worktree', 'add', '-q', worktree, '-b', 'feature/F1-live']);
  const inTree = (name: string): string => path.join(worktree, name);
  const state = path.join(project, 'tasks', 'features', 'F1', 'feature-state.md');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('gate-shown: yes', `gate-shown: yes\nfeature-worktree: ${worktree}`));
  // Dirty before the run: one is changed again by the command, the other is left alone.
  fs.writeFileSync(inTree('dirty.txt'), 'changed before the run\n');
  fs.writeFileSync(inTree('left.txt'), 'changed before the run\n');
  const edited = inTree('src/a.txt');
  const atReview = fs.readFileSync(state, 'utf8').replace('step=code', 'step=review');
  const gen = { command: 'node gen.js' };
  const edit = { file_path: edited, old_string: 'src/a.txt', new_string: 'edited' };
  const read = { file_path: inTree('src/none.txt') };
  const agent = { subagent_type: 'story-builder', prompt: 'Review the change.' };
  const status = { command: 'git status' };
  const server = { command: 'node server.js' };
  const script = [
    { emit: INIT },
    { emit: { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Look' } }, parent_tool_use_id: null } },
    says('Looking at the tree.'),
    thinks('Run the generator first.'),
    savedUpTo(1),
    // Written with no pause after the call: a quick command is over before the worker has read its line.
    calls('toolu_gen', 'Bash', gen),
    { write: inTree('src/new.txt'), text: 'new\n' },
    { write: inTree('src/gen.txt'), text: 'generated again\n' },
    { remove: inTree('src/old.txt') },
    { write: inTree('dirty.txt'), text: 'changed by the command as well\n' },
    COMMAND,
    answers('toolu_gen', 'generated 3 files'),
    savedUpTo(2),
    calls('toolu_edit', 'Edit', edit),
    { write: inTree('src/a.txt'), text: 'edited\n' },
    answers('toolu_edit', 'The file was updated.'),
    calls('toolu_read', 'Read', read),
    answers('toolu_read', 'File does not exist.', true),
    savedUpTo(4),
    { write: state, text: atReview },
    calls('toolu_agent', 'Agent', agent),
    { emit: { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Review the change.' }] }, ...SUB } },
    thinks('Check the diff.', SUB),
    says('Reading the diff.', SUB),
    calls('toolu_status', 'Bash', status, SUB),
    answers('toolu_status', 'nothing to commit', false, SUB),
    savedUpTo(6),
    answers('toolu_agent', 'handed back'),
    calls('toolu_server', 'Bash', server),
    DONE,
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    const began = Date.now();
    const { run } = await rig.started('proj', 'F1');
    const records = await savedRecords(project, 8);
    const ended = Date.now();

    const main = { agent: 'orchestrator', agentId: null };
    const sub = { agent: 'story-builder', agentId: 'agent-1' };
    const code = { story: 'S1', step: 'code' };
    const review = { story: 'S1', step: 'review' };
    const tool = (name: string, input: object, result: string | null) => ({ kind: 'tool', tool: name, input, result, trimmed: false, isError: false, files: [] as string[], thinking: null });
    const message = (text: string) => ({ kind: 'message', tool: null, input: null, result: text, trimmed: false, isError: false, files: [] as string[], thinking: null });
    const expected = [
      { ...main, ...code, ...message('Looking at the tree.') },
      { ...main, ...code, ...tool('Bash', gen, 'generated 3 files'), thinking: 'Run the generator first.', files: ['dirty.txt', 'src/gen.txt', 'src/new.txt', 'src/old.txt'] },
      { ...main, ...code, ...tool('Edit', edit, 'The file was updated.'), files: ['src/a.txt'] },
      { ...main, ...code, ...tool('Read', read, 'File does not exist.'), isError: true },
      { ...sub, ...review, ...message('Reading the diff.'), thinking: 'Check the diff.' },
      { ...sub, ...review, ...tool('Bash', status, 'nothing to commit') },
      { ...main, ...review, ...tool('Agent', agent, 'handed back') },
      { ...main, ...review, ...tool('Bash', server, null) },
    ].map((record, index) => ({ v: 1, n: index + 1, run, ...record }));

    assert.equal(records.length, expected.length, `one record per step: ${JSON.stringify(records)}`);
    for (const [index, record] of records.entries()) {
      assert.deepEqual(Object.keys(record).sort(), FIELDS, `record ${index + 1} has every field the README names`);
      const got = timeless(record);
      // A call that never got an answer: whether it counts as an error is not said.
      const want = index === 7 ? { ...expected[index], isError: got['isError'] } : expected[index];
      assert.deepEqual(got, want, `record ${index + 1}`);
      assert.match(String(record['ts']), ISO_UTC, `record ${index + 1}: ts`);
      const at = Date.parse(String(record['ts']));
      assert.ok(at >= began - 1000 && at <= ended + 1000, `record ${index + 1}: ts is when it finished`);
      if (record['kind'] === 'tool') assert.equal(typeof record['ms'], 'number', `record ${index + 1}: ms`);
    }
    const times = records.map((record) => Date.parse(String(record['ts'])));
    assert.deepEqual(times, [...times].sort((a, b) => a - b), 'the records are in the order they finished');
    assert.ok(Number(records[1]?.['ms']) >= 4000, `the command took five seconds, ms says ${String(records[1]?.['ms'])}`);
  } finally {
    await rig.dispose();
  }
});

test('AC1 in a Feature worktree the files changed are paths relative to the worktree, and no edit is listed twice', async () => {
  const project = stepProject(null);
  const worktree = path.join(tempDir('worker-wt-'), 'proj-f1');
  git(project, ['worktree', 'add', '-q', worktree, '-b', 'feature/F1-live']);
  const state = path.join(project, 'tasks', 'features', 'F1', 'feature-state.md');
  const text = fs.readFileSync(state, 'utf8').replace('gate-shown: yes', `gate-shown: yes\nfeature-worktree: ${worktree}`);
  fs.writeFileSync(state, text);
  const inTree = (name: string): string => path.join(worktree, name);
  const edit = (name: string) => ({ file_path: inTree(name), old_string: 'a', new_string: 'b' });
  const script = [
    { emit: INIT },
    says('Starting.'),
    savedUpTo(1),
    calls('toolu_gen', 'Bash', { command: 'node gen.js' }),
    { write: inTree('src/gen.txt'), text: 'generated in the worktree\n' },
    answers('toolu_gen', 'ok'),
    savedUpTo(2),
    calls('toolu_edit', 'Edit', edit('src/a.txt')),
    { write: inTree('src/a.txt'), text: 'edited\n' },
    answers('toolu_edit', 'ok'),
    savedUpTo(3),
    calls('toolu_rm', 'Bash', { command: 'rm src/old.txt' }),
    { remove: inTree('src/old.txt') },
    answers('toolu_rm', 'ok'),
    savedUpTo(4),
    // An edit and a command asked for together: both calls are read before either has run.
    calls('toolu_edit2', 'Edit', edit('dirty.txt')),
    calls('toolu_new', 'Bash', { command: 'echo x > new.txt' }),
    { write: inTree('dirty.txt'), text: 'edited as well\n' },
    answers('toolu_edit2', 'ok'),
    savedUpTo(5),
    { write: inTree('new.txt'), text: 'x\n' },
    answers('toolu_new', 'ok'),
    savedUpTo(6),
    // A read that is answered while a command is still running.
    calls('toolu_slow', 'Bash', { command: 'node slow.js' }),
    calls('toolu_look', 'Read', { file_path: inTree('left.txt') }),
    { write: inTree('slow.txt'), text: 'slow\n' },
    answers('toolu_look', 'left.txt'),
    savedUpTo(7),
    answers('toolu_slow', 'ok'),
    DONE,
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    await rig.started('proj', 'F1');
    const records = await savedRecords(project, 8);
    assert.deepEqual(records.map((record) => timeless(record)['files']), [
      [], ['src/gen.txt'], ['src/a.txt'], ['src/old.txt'], ['dirty.txt'], ['new.txt'], [], ['slow.txt'],
    ]);
  } finally {
    await rig.dispose();
    fs.rmSync(path.dirname(worktree), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// A step record as the README describes it, for a file a test writes itself.
const record = (n: number): Line => ({
  v: 1, n, ts: '2026-12-10T10:00:00.000Z', run: '00000000-0000-4000-8000-000000000001', agent: 'orchestrator', agentId: null,
  story: null, step: null, kind: 'message', tool: null, input: null, result: `message ${n}`, trimmed: false, isError: false,
  files: [], thinking: null, ms: 0,
});

const numbers = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('AC3 pages and live record: 450 records in three pages, then one more reaches a connected client as event: step', async () => {
  const project = stepProject(null);
  writeFeature(project, 'F2');
  fs.writeFileSync(stepsFile(project), numbers(1, 450).map((n) => `${JSON.stringify(record(n))}\n`).join(''));
  const script = [{ emit: INIT }, says('One more.'), DONE];
  const rig = await startRig({ stub: { go: true, script }, projects: { proj: project } });
  try {
    const first = await page(rig);
    assert.equal(first.next, 200, 'the default page is 200 records');
    const second = await page(rig, `?after=${first.next}`);
    assert.equal(second.next, 400);
    const third = await page(rig, `?after=${second.next}`);
    assert.equal(third.next, null);
    const all = [...first.steps, ...second.steps, ...third.steps];
    assert.deepEqual(all.map((step) => step['n']), numbers(1, 450), 'no gap and no repeat');
    assert.deepEqual(all[0], record(1), 'the record is given as it is in the file');
    assert.deepEqual([first.total, second.total, third.total], [450, 450, 450]);

    const whole = await page(rig, '?limit=1000');
    assert.deepEqual([whole.steps.length, whole.next], [450, null]);
    const one = await page(rig, '?after=7&limit=1');
    assert.deepEqual([one.steps.map((step) => step['n']), one.next], [[8], 8]);
    const exact = await page(rig, '?after=250&limit=200');
    assert.deepEqual([exact.steps.length, exact.next], [200, null], 'a last page that is exactly full has no next');
    assert.deepEqual(await page(rig, '?after=450'), { steps: [], next: null, total: 450 });
    assert.deepEqual(await page(rig, '', 'F2'), { steps: [], next: null, total: 0 }, 'a Feature with no step file');
    for (const bad of ['?limit=0', '?limit=1001', '?limit=x', '?after=-1', '?after=1.5']) {
      const reply = await request(rig.worker.port, 'GET', `/api/features/proj/F1/steps${bad}`);
      assert.equal(reply.status, 400, `${bad}: ${reply.text}`);
    }
    assert.equal((await request(rig.worker.port, 'GET', '/api/features/proj/nothing/steps')).status, 404);
    assert.equal((await request(rig.worker.port, 'POST', '/api/features/proj/F1/steps')).status, 405);

    await rig.started('proj', 'F1');
    const client = await rig.stream('proj', 'F1');
    try {
      rig.stub.go();
      await waitFor(() => (stepFrames(client).length > 0 ? true : undefined), 10000, 'the new record arrives as event: step');
      const added = await savedRecords(project, 451);
      assert.equal(added.length, 451);
      assert.deepEqual([added[450]?.['n'], added[450]?.['result']], [451, 'One more.'], 'the numbers go on');
      assert.deepEqual(stepFrames(client).map((frame) => frame.data), [added[450]], 'only the new record, as it was saved');
      const tail = await page(rig, '?after=450');
      assert.deepEqual([tail.steps, tail.next, tail.total], [[added[450]], null, 451]);
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});
