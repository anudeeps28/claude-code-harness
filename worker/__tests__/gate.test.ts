// The plan gate (story 6j2VjG4g28qV4rH2): the gate ends the planning session and holds no slot (AC1), approval only
// when all is answered (AC2), no build without it (AC3) and questions of any kind (AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { startServer } from '../lib/server.js';
import { cleanup, request, tempHome, useToken } from './helpers.js';
import { gone } from './control-helpers.js';
import {
  addQuestion, answered, answersOf, atGate, conflict, detailOf, gate, PLAN_GATE, planScript, Q1, Q2,
  question, slotsBecome, slotsOf, stateOf, taken, told, upNext, WRITING,
} from './gate-helpers.js';
import { built, cardSaying, eventually, finish, finishingScript, queue, queueFile, runOf } from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import { writeProjectsFile } from './sse.js';
import { aliveOf, makeStub } from './stub.js';
import type { StubConfig } from './stub.js';

// A worker in this process, the only way to shorten the wait after the gate.
async function inProcess(project: string, config: StubConfig, gateMs: number) {
  const stub = makeStub(config);
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const server = await startServer({ home, port: 0, timings: { gateMs } });
  useToken(server.port, home);
  return {
    stub,
    home,
    port: server.port,
    dispose: async () => {
      await server.close();
      stub.dispose();
      cleanup(path.dirname(home), path.dirname(project));
    },
  };
}

// A project whose Features have a task file and no plan yet.
function unplanned(...fids: readonly string[]): string {
  const project = runProject('proj', {});
  for (const fid of fids) writeTask(project, fid);
  return project;
}

test('AC1 the gate ends a session that stays in its turn and frees its slot', async () => {
  const project = unplanned('F1');
  const worker = await inProcess(project, { script: planScript('open'), stayAlive: true, grandchild: true }, 500);
  try {
    assert.equal(await taken(worker.port, 'F1', 'plan'), 1);
    const run = await told(worker, '/implement F1');
    await cardSaying(worker.port, 'proj', 'F1', WRITING);
    assert.deepEqual(await slotsOf(worker.port), { inUse: 1, total: 5 }, 'a planning run holds a slot');
    assert.doesNotMatch(queueFile(worker.home), /"F1"/, 'it leaves the list as it starts');
    assert.ok(run.grandchildPid !== null);
    assert.deepEqual(await aliveOf([run.pid]), [run.pid], 'the program is on before the gate');

    worker.stub.signal('show-F1');
    await gone(run.pid, run.grandchildPid);
    await slotsBecome(worker.port, 0, 5);
    const card = await cardSaying(worker.port, 'proj', 'F1', PLAN_GATE);
    assert.equal(card.column, 'needsYou');
    assert.deepEqual(await upNext(worker.port), []);
  } finally {
    await worker.dispose();
  }
});

test('AC1 a planning run that shows no gate stays open', async () => {
  const project = unplanned('F1', 'F2');
  const worker = await inProcess(project, { script: planScript('open'), stayAlive: true }, 300);
  try {
    await taken(worker.port, 'F1', 'plan');
    const quiet = await told(worker, '/implement F1');
    await taken(worker.port, 'F2', 'plan');
    const shown = await told(worker, '/implement F2');
    // Started after F1 and ended at its gate: by then F1 has been on for longer than the wait.
    worker.stub.signal('show-F2');
    await gone(shown.pid);
    assert.deepEqual(await aliveOf([quiet.pid]), [quiet.pid], 'no gate was shown for F1, so its program is left on');
    assert.equal(worker.stub.inputClosed(quiet.pid), false);
    await slotsBecome(worker.port, 1, 5);
  } finally {
    await worker.dispose();
  }
});

test('AC1 the turn that showed the gate is over: the session ends and the card is the plan gate', async () => {
  const project = unplanned('F1');
  // Far shorter than the 60 s after gate-shown: only the end of the turn can end it in time.
  const rig = await startRig({ stub: { script: planScript('turn') }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await taken(port, 'F1', 'plan');
    const run = await told(rig, '/implement F1');
    await cardSaying(port, 'proj', 'F1', WRITING);
    rig.stub.signal('show-F1');
    await gone(run.pid);
    await slotsBecome(port, 0, 5);
    assert.equal((await cardSaying(port, 'proj', 'F1', PLAN_GATE)).column, 'needsYou');
    const detail = await detailOf(port, 'F1');
    assert.deepEqual(detail.gate, gate(true, false, ['q1', 'q2'], false, false));
    assert.deepEqual(detail.questions.map((q) => [q.id, q.text, q.answer, q.options.map((o) => o.id)]), [
      ['q1', Q1.text, null, ['a', 'b']],
      ['q2', Q2.text, null, ['a', 'b']],
    ]);
  } finally {
    await rig.dispose();
  }
});

test('AC2 approve is refused while one question is open, and writes the approval when all are answered', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: [{ gate: 'never' }] }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    assert.deepEqual(await answered(port, 'F1', { question: 'q1', option: 'b' }), gate(true, false, ['q2'], false, false));
    const before = stateOf(project, 'F1');
    assert.match(before, /^plan-approved: no$/m);

    await conflict(port, 'F1', 'approve', /q2|Which page name/);
    assert.equal(stateOf(project, 'F1'), before, 'feature-state.md is unchanged byte for byte');
    assert.equal((await detailOf(port, 'F1')).gate.canApprove, false);
    // The script itself refuses the same, so the 409 is not the worker's own count.
    const script = path.join(project, '.claude', 'skills', 'implement', 'bin', 'feature-state.js');
    const direct = spawnSync(process.execPath, [script, 'approve', '--feature', 'F1', '--root', project], { encoding: 'utf8' });
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(direct.stdout, /^unanswered: q2 /m);
    assert.equal(stateOf(project, 'F1'), before);
    assert.deepEqual(await upNext(port), [], 'a refused approval queues nothing');

    assert.deepEqual(await answered(port, 'F1', { question: 'q2', option: 'a' }), gate(true, false, [], false, true));
    await taken(port, 'F1', 'approve');
    assert.deepEqual(answersOf(project, 'F1'), { q1: 'b', q2: 'a' });
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
  } finally {
    await rig.dispose();
  }
});

test('AC3 an answered and unapproved Feature never starts, also after a restart', async () => {
  const project = runProject('proj', { F2: {}, F3: {} });
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: [{ gate: 'never' }] }, projects: { proj: project } });
  let second: Awaited<ReturnType<typeof rig.again>> | undefined;
  try {
    const { port } = rig.worker;
    await answered(port, 'F1', { question: 'q1', option: 'a' });
    assert.equal((await answered(port, 'F1', { question: 'q2', option: 'a' })).canApprove, true);
    // A Feature queued after the answers is built: the scheduler has been round since.
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    assert.equal(runOf(rig, 'F1'), undefined);

    await rig.worker.stop();
    second = await rig.again();
    assert.equal(rig.stub.runs().length, 1, 'the restart starts nothing by itself');
    const reply = await request(second.port, 'POST', '/api/features/proj/F3/start');
    assert.equal(reply.status, 202, reply.text);
    await built(rig, 'F3');
    assert.equal(runOf(rig, 'F1'), undefined, 'no click, no build');
    assert.doesNotMatch(queueFile(rig.home), /"F1"/);
    assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m);
    assert.equal((await cardSaying(second.port, 'proj', 'F1', PLAN_GATE)).column, 'needsYou');
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

test('AC3 approved with the only slot taken it waits; when the slot frees /implement --resume builds it', async () => {
  const project = runProject('proj', { F2: {} });
  atGate(project, 'F1');
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');
    await answered(port, 'F1', { question: 'q1', option: 'a' });
    await answered(port, 'F1', { question: 'q2', option: 'a' });
    assert.equal(await taken(port, 'F1', 'approve'), 1);
    assert.deepEqual(await upNext(port), [['F1', 'build', 1]]);
    assert.equal(rig.stub.runs().length, 1, 'only the build that holds the slot');

    finish(rig, 'F2');
    await told(rig, '/implement --resume F1');
    await eventually(() => (/"F1"/.test(queueFile(rig.home)) ? undefined : true), 'F1 leaves the list');
    assert.equal(rig.stub.runs().length, 2);
  } finally {
    await rig.dispose();
  }
});

test('AC4 a question of a kind the worker does not know is listed, answered and counted like any other', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1', [question('m1', 'Main has moved on?', 'main-changed')]);
  addQuestion(project, 'F1', question('x1', 'Something new?', 'tide-table-7'));
  const rig = await startRig({ projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const listed = await detailOf(port, 'F1');
    assert.deepEqual(listed.questions.map((q) => [q.id, q.kind, q.text, q.answer]), [
      ['m1', 'main-changed', 'Main has moved on?', null],
      ['x1', 'tide-table-7', 'Something new?', null],
    ]);
    assert.deepEqual(listed.gate, gate(true, false, ['m1', 'x1'], false, false));

    assert.deepEqual(await answered(port, 'F1', { question: 'x1', option: 'b' }), gate(true, false, ['m1'], false, false));
    assert.deepEqual(answersOf(project, 'F1'), { m1: null, x1: 'b' });
    assert.deepEqual(await answered(port, 'F1', { question: 'm1', option: 'a' }), gate(true, false, [], false, true));
    assert.deepEqual((await detailOf(port, 'F1')).questions.map((q) => q.answer), ['a', 'b']);
    assert.match(execFileSync(process.execPath, [path.join(project, '.claude', 'skills', 'implement', 'bin', 'questions.js'), 'list', '--feature', 'F1', '--root', project], { encoding: 'utf8' }), /x1 answered: b/);
  } finally {
    await rig.dispose();
  }
});
