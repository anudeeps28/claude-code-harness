// A typed answer goes into the plan before the approval (AC5), and an answer to a build's own question restarts that
// build in the slot it kept (AC8) (story 6j2VjG4g28qV4rH2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { featureState, gone, sessionOf } from './control-helpers.js';
import {
  answered, answersOf, atGate, conflict, detailOf, gate, nextRuns, question, replanScript, slotsBecome, slotsOf, stateOf,
  taken, told, upNext, WRITING,
} from './gate-helpers.js';
import { built, cardOf, cardSaying, eventually, finish, finishingScript, queue } from './queue-helpers.js';
import { runProject, startRig } from './run-helpers.js';
import { emit, INIT, said, sessionState, turnEndingWith } from './turn-helpers.js';

const TYPED = 'orders_v2, with the old rows kept';

test('AC5 a typed answer keeps Approve off until the plan was updated and the gate shown again', async () => {
  const project = runProject('proj', { F2: {} });
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  let second: Awaited<ReturnType<typeof rig.again>> | undefined;
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await answered(port, 'F1', { question: 'q1', custom: TYPED });
    assert.deepEqual(await answered(port, 'F1', { question: 'q2', option: 'a' }), gate(true, false, [], true, false));
    assert.deepEqual(answersOf(project, 'F1'), { q1: { custom: TYPED }, q2: 'a' });
    await conflict(port, 'F1', 'approve', /q1|typed|plan/i);
    assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m);

    assert.equal(await taken(port, 'F1', 'revise'), 1);
    assert.deepEqual(await upNext(port), [['F1', 'plan', 1]], 'the only slot is taken, so the update waits');
    assert.equal(rig.stub.runs().length, 1);

    nextRuns(rig.stub, { script: replanScript() });
    finish(rig, 'F2');
    const run = await told(rig, '/implement --resume F1');
    await cardSaying(port, 'proj', 'F1', WRITING);
    await slotsBecome(port, 1, 1);
    assert.deepEqual(await upNext(port), []);
    // What the planning run finds when it resumes: nothing it could take as the approval.
    const resume = featureState(project, ['resume', '--feature', 'F1']);
    assert.match(resume, /^show-gate:/m);
    assert.doesNotMatch(resume, /^approve:/m);

    rig.stub.signal('show-F1');
    await gone(run.pid);
    await slotsBecome(port, 0, 1);
    await eventually(async () => ((await detailOf(port, 'F1')).gate.canApprove ? true : undefined), 'approve is possible again');
    assert.deepEqual((await detailOf(port, 'F1')).gate, gate(true, false, [], false, true));
    assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m, 'the planning run approves nothing');
    assert.deepEqual(await upNext(port), [], 'and nothing is queued by it');

    await rig.worker.stop();
    second = await rig.again();
    assert.deepEqual((await detailOf(second.port, 'F1')).gate, gate(true, false, [], false, true), 'the answer is still in the plan after a restart');
    assert.deepEqual(
      await answered(second.port, 'F1', { question: 'q1', custom: 'orders_v3' }),
      gate(true, false, [], true, false),
      'a new typed answer is not in the plan yet',
    );
    await conflict(second.port, 'F1', 'approve', /q1|typed|plan/i);
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

test('AC5 after the update the Feature can be approved and is built', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: replanScript() }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await answered(port, 'F1', { question: 'q1', custom: TYPED });
    await answered(port, 'F1', { question: 'q2', option: 'a' });
    await taken(port, 'F1', 'revise');
    const run = await told(rig, '/implement --resume F1');
    rig.stub.signal('show-F1');
    await gone(run.pid);
    await eventually(async () => ((await detailOf(port, 'F1')).gate.canApprove ? true : undefined), 'approve is possible');

    nextRuns(rig.stub, { script: finishingScript() });
    await taken(port, 'F1', 'approve');
    await told(rig, '/implement --resume F1', [run.pid]);
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
    assert.match(fs.readFileSync(path.join(project, 'tasks', 'features', 'F1', 'plan.md'), 'utf8'), /## Answers/);
  } finally {
    await rig.dispose();
  }
});

test('AC8 an answer to a build\'s own question restarts that build in its slot, once none is open', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  const asking = [
    { claim: true },
    ...emit(sessionState('running'), INIT, said('I need two answers.')),
    { questions: [question('pause-1', 'Keep the old table?'), question('pause-2', 'Keep the old page?')] },
    ...turnEndingWith('I need two answers.'),
  ];
  const rig = await startRig({ stub: { script: asking }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await gone(first.pid);
    await cardSaying(port, 'proj', 'F1', /^Question/);
    // F2 wants the slot all along: were it freed, F2 would be built.
    await queue(rig, 'proj', 'F2');
    const held = { inUse: 1, total: 1 };
    assert.deepEqual(await slotsOf(port), held);

    nextRuns(rig.stub, { script: [{ claim: true }, { gate: 'never' }] });
    assert.deepEqual(await answered(port, 'F1', { question: 'pause-1', option: 'a' }), gate(true, true, ['pause-2'], false, false));
    assert.equal((await cardOf(port, 'proj', 'F1')).status.startsWith('Question'), true, 'one question is still open');
    assert.deepEqual(await slotsOf(port), held);
    assert.equal(rig.stub.runs().length, 1);

    await answered(port, 'F1', { question: 'pause-2', option: 'b' });
    assert.deepEqual(await slotsOf(port), held);
    const second = await told(rig, '/implement --resume F1', [first.pid]);
    assert.deepEqual(await slotsOf(port), held);
    assert.notEqual(sessionOf(second), sessionOf(first), 'a new session');
    assert.equal(rig.stub.runs().length, 2, 'one new program, and F2 still waits');
    assert.deepEqual(await upNext(port), [['F2', 'build', 1]]);
    assert.deepEqual(answersOf(project, 'F1'), { 'pause-1': 'a', 'pause-2': 'b' });
  } finally {
    await rig.dispose();
  }
});
