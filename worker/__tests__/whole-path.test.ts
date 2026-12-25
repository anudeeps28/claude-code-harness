// One Feature the whole way through the worker (F.3), and the same path with the worker stopped while it plans and
// crashed while it builds (F.4). Every move follows from the one before it; nothing is prepared in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { accepted, gone,messageOf, PAUSED, saveStep, textOf, until } from './control-helpers.js';
import {
  answered, answersOf, gate, nextRuns, PLAN_GATE, planScript, programsOn, replanScript, slotsBecome, slotsOf, stateOf,
  taken, told, upNext, WRITING,
} from './gate-helpers.js';
import { cardSaying, eventually, finishingScript, queueFile } from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import type { StubConfig, StubRun } from './stub.js';

const oneSlot = { inUse: 1, total: 1 };
const noSlot = { inUse: 0, total: 1 };

// A build that starts its first story and stays until it is ended.
const HOLDING: StubConfig = {
  script: [{ claim: true }, { state: ['set', '--feature', '$FID', '--story', 'S1', 'status=running', 'step=code'] }, { gate: 'never' }],
  stayAlive: true,
};
const OPENS_PR: StubConfig = { script: finishingScript() };

async function rigOf() {
  const project = runProject('proj', {});
  writeTask(project, 'F1');
  const rig = await startRig({ stub: { script: planScript() }, settings: { slots: 1 }, projects: { proj: project } });
  return { rig, project };
}

const building = (project: string) => eventually(() => (/status=running step=code/.test(stateOf(project, 'F1')) ? true : undefined), 'the story is being built');
const planWritten = (project: string) => eventually(() => ('q2' in answersOf(project, 'F1') ? true : undefined), 'the plan is written');
const messages = (rig: Rig, runs: readonly StubRun[]) => runs.map((run) => messageOf(rig, run));

test('F.3 plan, gate, answers, approval, queue, build, pause, resume, PR opened, slot free', async () => {
  const { rig, project } = await rigOf();
  try {
    const { port } = rig.worker;
    assert.deepEqual(await slotsOf(port), noSlot);

    await taken(port, 'F1', 'plan');
    const plan = await told(rig, '/implement F1');
    await cardSaying(port, 'proj', 'F1', WRITING);
    assert.deepEqual(await slotsOf(port), oneSlot, 'one slot while it plans');
    rig.stub.signal('show-F1');
    await gone(plan.pid);
    await slotsBecome(port, 0, 1);
    assert.equal((await cardSaying(port, 'proj', 'F1', PLAN_GATE)).column, 'needsYou');

    await answered(port, 'F1', { question: 'q1', option: 'b' });
    assert.deepEqual(await answered(port, 'F1', { question: 'q2', option: 'a' }), gate(true, false, [], false, true));
    assert.deepEqual(await slotsOf(port), noSlot, 'none while the plan waits at its gate');

    nextRuns(rig.stub, HOLDING);
    await taken(port, 'F1', 'approve');
    const build = await told(rig, '/implement --resume F1');
    await building(project);
    await slotsBecome(port, 1, 1);
    assert.equal((await cardSaying(port, 'proj', 'F1', /^Building/)).column, 'running');
    assert.doesNotMatch(queueFile(rig.home), /"F1"/);

    await accepted(port, 'F1', 'pause');
    saveStep(project, 'F1', 'green');
    await until(port, 'F1', 'paused', PAUSED);
    await gone(build.pid);
    assert.deepEqual(await slotsOf(port), oneSlot, 'a paused build keeps its slot');

    nextRuns(rig.stub, OPENS_PR);
    await accepted(port, 'F1', 'resume');
    const last = await told(rig, '/implement --resume F1', [build.pid]);
    assert.deepEqual(await slotsOf(port), oneSlot);
    rig.stub.signal('finish-F1');
    await slotsBecome(port, 0, 1);
    await eventually(async () => ((await programsOn(rig)) === 0 ? true : undefined), 'no program is left');
    assert.equal((await cardSaying(port, 'proj', 'F1', /^PR/)).column, 'inPr');

    assert.equal(rig.stub.runs().length, 3);
    assert.deepEqual(messages(rig, [plan, build, last]), ['/implement F1', '/implement --resume F1', '/implement --resume F1']);
  } finally {
    await rig.dispose();
  }
});

const runsText = (rig: Rig): string => JSON.stringify(JSON.parse(fs.readFileSync(path.join(rig.home, 'runs.json'), 'utf8')));

test('F.4 a stop while it plans and a crash while it builds: nothing runs twice, starts by itself or is lost', async () => {
  const { rig, project } = await rigOf();
  const workers: Awaited<ReturnType<Rig['again']>>[] = [];
  rig.stub.noteOthers();
  try {
    await taken(rig.worker.port, 'F1', 'plan');
    const plan = await told(rig, '/implement F1');
    await planWritten(project);
    await cardSaying(rig.worker.port, 'proj', 'F1', WRITING);
    assert.match(runsText(rig), /"running"/, 'the stop comes while the planning run is on');

    await rig.worker.stop();
    await gone(plan.pid);
    const second = await rig.again();
    workers.push(second);
    // A planning run whose questions are written may say both "Question" and "Paused".
    assert.match((await until(second.port, 'F1', 'paused')).status, /Paused/);
    assert.deepEqual(await upNext(second.port), []);
    assert.equal(rig.stub.runs().length, 1, 'nothing starts by itself');
    assert.match(stateOf(project, 'F1'), /^plan-approved: no$/m);

    nextRuns(rig.stub, { script: replanScript() });
    await accepted(second.port, 'F1', 'resume');
    const replan = await told(rig, '/implement --resume F1');
    rig.stub.signal('show-F1');
    await gone(replan.pid);
    await slotsBecome(second.port, 0, 1);
    await answered(second.port, 'F1', { question: 'q1', option: 'b' });
    await answered(second.port, 'F1', { question: 'q2', option: 'a' });

    nextRuns(rig.stub, HOLDING);
    await taken(second.port, 'F1', 'approve');
    const build = await told(rig, '/implement --resume F1', [replan.pid]);
    await building(project);
    const before = { queue: queueFile(rig.home), answers: answersOf(project, 'F1'), log: textOf(project, 'F1', 'progress.log') };
    assert.match(runsText(rig), /"running"/);

    await second.crash();
    const third = await rig.again();
    workers.push(third);
    await gone(build.pid);
    const card = await until(third.port, 'F1', 'paused', PAUSED);
    assert.equal(card.column, 'running');
    assert.doesNotMatch(runsText(rig), /"running"/);
    assert.equal(rig.stub.runs().length, 3, 'the crash starts nothing again');
    assert.deepEqual(await upNext(third.port), []);
    assert.doesNotMatch(before.queue, /"F1"/);
    assert.deepEqual(answersOf(project, 'F1'), before.answers);
    assert.ok(textOf(project, 'F1', 'progress.log').startsWith(before.log), 'the log is only added to');
    assert.match(stateOf(project, 'F1'), /^plan-approved: yes$/m);
    assert.deepEqual(await slotsOf(third.port), oneSlot);

    nextRuns(rig.stub, OPENS_PR);
    await accepted(third.port, 'F1', 'resume');
    await told(rig, '/implement --resume F1', [replan.pid, build.pid]);
    rig.stub.signal('finish-F1');
    await slotsBecome(third.port, 0, 1);
    await cardSaying(third.port, 'proj', 'F1', /^PR/);
    await eventually(async () => ((await programsOn(rig)) === 0 ? true : undefined), 'no program is left');
    assert.equal(rig.stub.runs().length, 4);
    assert.deepEqual(rig.stub.runs().map((r) => r.alive), [[], [], [], []], 'no program ever ran beside another');
  } finally {
    for (const worker of workers) await worker.stop();
    await rig.dispose();
  }
});
