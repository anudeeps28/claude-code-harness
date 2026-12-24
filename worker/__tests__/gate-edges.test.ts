// The edges of the plan gate (story 6j2VjG4g28qV4rH2): a planning run that shows no gate, a gate that cannot be set
// back, typed answers that changed or were never worked in, untrusted text, clicks at once, and answers that must not
// restart a build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plainWords } from '../lib/implement-scripts.js';
import { accepted, gone, until } from './control-helpers.js';
import {
  answered, answersOf, atGate, BUSY, conflict, detailOf, errorOf, gate, nextRuns, post, Q1, Q2, question, replanScript,
  sendAnswer, slotsOf, stateOf, taken, told, upNext,
} from './gate-helpers.js';
import { built, cardSaying, eventually, finish, finishingScript, queue, queueFile } from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import { isAlive } from './stub.js';
import { said, turnEndingWith } from './turn-helpers.js';

const ASKS = [...BUSY, { questions: [question('pause-1', 'Keep the old table?')] }];

// One of the project's scripts refuses a call with `word` in it, naming the project folder both as it was given and as
// it really is, and does everything else.
function refusing(project: string, name: string, word: string): void {
  const bin = path.join(project, '.claude', 'skills', 'implement', 'bin');
  fs.renameSync(path.join(bin, name), path.join(bin, `real-${name}`));
  fs.writeFileSync(path.join(bin, name), [
    "const { spawnSync } = require('node:child_process');",
    'const args = process.argv.slice(2);',
    `if (args.includes('${word}')) {`,
    "  const root = args[args.indexOf('--root') + 1];",
    "  process.stderr.write(`${root}/tasks is locked, also known as ${require('node:fs').realpathSync(root)}/tasks\\n`);",
    '  process.exit(1);',
    '}',
    `const run = spawnSync(process.execPath, [require('node:path').join(__dirname, 'real-${name}'), ...args], { stdio: 'inherit' });`,
    'process.exit(run.status);',
    '',
  ].join('\n'));
}

// The reason is there and no folder of this machine is.
function saysWhyWithoutFolders(text: string, project: string): void {
  assert.match(text, /\.\/tasks is locked, also known as \.\/tasks/);
  assert.equal(text.includes(project), false, text);
  assert.equal(text.includes(path.basename(path.dirname(project))), false, text);
}

test('a planning run whose turn is over with no gate is "Waiting on you", not "Question"', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'F1');
  const stories = JSON.stringify([{ id: 'S1', title: 'First story', state: 'OPEN', blockers: [] }]);
  const script = [
    ...BUSY,
    { write: 'tasks/features/$FID/stories.json', text: stories },
    { state: ['init', '--feature', '$FID', '--title', 'Planned', '--stories', 'tasks/features/$FID/stories.json'] },
    { questions: [Q1, Q2] },
    ...turnEndingWith('Tell me more first.'),
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await taken(port, 'F1', 'plan');
    const run = await told(rig, '/implement F1');
    const card = await cardSaying(port, 'proj', 'F1', /^Waiting on you$/);
    assert.equal(card.column, 'needsYou');
    assert.equal(isAlive(run.pid), true, 'the open questions did not end it');
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 5 });
  } finally {
    await rig.dispose();
  }
});

test('a gate that cannot be set back starts nothing, and the reason is said', async () => {
  const project = runProject('proj', { F2: {} });
  atGate(project, 'F1');
  atGate(project, 'F3');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await taken(port, 'F1', 'revise');
    refusing(project, 'feature-state.js', 'gate-shown=no');
    await conflict(port, 'F3', 'revise', /could not be set back.*locked/);
    assert.deepEqual(await upNext(port), [['F1', 'plan', 1]], 'F3 is not queued');

    finish(rig, 'F2');
    const card = await cardSaying(port, 'proj', 'F1', /could not be set back/);
    saysWhyWithoutFolders(card.status, project);
    assert.equal(rig.stub.runs().length, 1, 'no planning run was started');
  } finally {
    await rig.dispose();
  }
});

test('a typed answer changed while the plan is updated, or given to a run that was stopped, is not in the plan', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: replanScript() }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await answered(port, 'F1', { question: 'q1', custom: 'first' });
    await answered(port, 'F1', { question: 'q2', option: 'a' });
    await taken(port, 'F1', 'revise');
    const first = await told(rig, '/implement --resume F1');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused');
    await gone(first.pid);
    assert.deepEqual((await detailOf(port, 'F1')).gate, gate(false, false, [], true, false), 'a stopped run marks nothing');

    await accepted(port, 'F1', 'resume');
    const second = await told(rig, '/implement --resume F1', [first.pid]);
    await answered(port, 'F1', { question: 'q1', custom: 'second' });
    rig.stub.signal('show-F1');
    await gone(second.pid);
    await eventually(async () => ((await detailOf(port, 'F1')).gate.shown ? true : undefined), 'the gate is shown again');
    assert.deepEqual((await detailOf(port, 'F1')).gate, gate(true, false, [], true, false));
    // The program has gone, but until the worker has saved that, the run is still on.
    const refused = await eventually(async () => {
      const reply = await post(port, 'F1', 'approve');
      return /a run is already on/.test(errorOf(reply)) ? undefined : reply;
    }, 'the run is saved as ended');
    assert.equal(refused.status, 409, refused.text);
    assert.match(errorOf(refused), /q1/);
  } finally {
    await rig.dispose();
  }
});

test('a typed answer is kept as it is written, never read as an option or by a shell', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const typed = '--option b "quoted" \'single\'; $(touch pwned) `id`\nsecond line \\ end';
    await answered(port, 'F1', { question: 'q1', custom: typed });
    await answered(port, 'F1', { question: 'q2', custom: '--root' });
    assert.deepEqual(answersOf(project, 'F1'), { q1: { custom: typed }, q2: { custom: '--root' } });
    assert.equal(fs.existsSync(path.join(project, 'pwned')), false);
    // 8 KB is counted in bytes, not in letters.
    assert.equal((await sendAnswer(port, 'F1', { question: 'q1', custom: 'é'.repeat(4097) })).status, 400);
    refusing(project, 'questions.js', '--option');
    const refused = await sendAnswer(port, 'F1', { question: 'q1', option: '--custom' });
    assert.equal(refused.status, 400, refused.text);
    saysWhyWithoutFolders(errorOf(refused), project);
  } finally {
    await rig.dispose();
  }
});

test('answers and approvals at once lose none and queue once', async () => {
  const project = runProject('proj', { F2: {} });
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: [{ gate: 'never' }] }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await Promise.all([answered(port, 'F1', { question: 'q1', option: 'b' }), answered(port, 'F1', { question: 'q2', option: 'a' })]);
    assert.deepEqual(answersOf(project, 'F1'), { q1: 'b', q2: 'a' });
    const replies = await Promise.all([post(port, 'F1', 'approve'), post(port, 'F1', 'approve')]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [202, 409]);
    assert.deepEqual(await upNext(port), [['F1', 'build', 1]]);
  } finally {
    await rig.dispose();
  }
});

test('an approval that could not be queued is queued by a second approve', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: [{ gate: 'never' }] }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await answered(port, 'F1', { question: 'q1', option: 'a' });
    await answered(port, 'F1', { question: 'q2', option: 'a' });
    fs.writeFileSync(path.join(rig.home, 'queue.json'), '{ broken');
    await conflict(port, 'F1', 'approve', /queue\.json/);
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
    fs.rmSync(path.join(rig.home, 'queue.json'));
    await taken(port, 'F1', 'approve');
    await built(rig, 'F1');
    assert.doesNotMatch(queueFile(rig.home), /"F1"/);
  } finally {
    await rig.dispose();
  }
});

test('an answer does not restart a build the person stopped', async () => {
  const project = runProject('proj', { F1: {} });
  const rig = await startRig({ stub: { script: [...ASKS, { gate: 'never' }] }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const run = await built(rig, 'F1');
    await cardSaying(port, 'proj', 'F1', /^Question/);
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused');
    await gone(run.pid);
    await answered(port, 'F1', { question: 'pause-1', option: 'a' });
    assert.match((await until(port, 'F1', 'paused')).status, /Paused/);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('an answer given while the asking run is still ending restarts the build once it has gone', async () => {
  const project = runProject('proj', { F1: {} });
  const rig = await startRig({ stub: { script: [...ASKS, ...turnEndingWith('I need an answer.'), { gate: 'linger' }] }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await eventually(() => (rig.stub.inputClosed(first.pid) ? true : undefined), 'the run is asked to end');
    nextRuns(rig.stub, { script: [{ claim: true }, { emit: said('Carrying on.') }, { gate: 'never' }] });
    await answered(port, 'F1', { question: 'pause-1', option: 'a' });
    assert.equal(rig.stub.runs().length, 1, 'nothing starts beside a run that is still there');
    rig.stub.signal('linger');
    await told(rig, '/implement --resume F1', [first.pid]);
  } finally {
    await rig.dispose();
  }
});

test('a Feature that a terminal is building takes no answer and no approval', async () => {
  const project = runProject('proj', { F1: { approved: false, story: 'story S1: status=committed title=Add alpha blockers= attempts=1' } });
  const rig = await startRig({ projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await conflict(port, 'F1', 'approve', /terminal/);
    await conflict(port, 'F1', 'revise', /terminal/);
    const reply = await sendAnswer(port, 'F1', { question: 'q1', option: 'a' });
    assert.equal(reply.status, 409, reply.text);
  } finally {
    await rig.dispose();
  }
});

test("a script's words lose the folder they are about, also one the project was registered through a link to", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-linked-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const real = path.join(home, 'really-here');
  const linked = path.join(home, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, linked, 'junction');
  const stderr = `${fs.realpathSync.native(real)}/tasks is locked, also known as ${linked}/tasks`;
  const said = plainWords({ id: 'p', path: linked }, { code: 1, stdout: '', stderr });
  assert.equal(said, './tasks is locked, also known as ./tasks');
});
