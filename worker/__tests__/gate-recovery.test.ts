// What must not go wrong around a plan gate that is updated, refused or waited on (story 6j2VjG4g28qV4rH2): nothing
// approves by itself, `slots` holds, a failed click changes nothing, and an answer is never a dead end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { accepted, featureState, gone, until } from './control-helpers.js';
import {
  answered, atGate, conflict, gate, nextRuns, planScript, post, question, replanScript, slotsBecome, slotsOf, stateOf, taken,
  told, upNext,
} from './gate-helpers.js';
import { built, cardOf, cardSaying, eventually, queue } from './queue-helpers.js';
import { runProject, startRig, taskFile, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { emit, INIT, sessionState, turnEndingWith } from './turn-helpers.js';

const BUSY = [{ claim: true }, ...emit(sessionState('running'), INIT)];
const STAY = { script: [{ claim: true }, { gate: 'never' }] };
const STORIES = JSON.stringify([{ id: 'S1', title: 'First story', state: 'OPEN', blockers: [] }]);

// A planning run that asks before its gate, then waits (`working`: it goes on until the test says so).
const asksBeforeGate = (working = false): readonly unknown[] => [
  ...BUSY,
  { write: 'tasks/features/$FID/stories.json', text: STORIES },
  { state: ['init', '--feature', '$FID', '--title', 'Planned', '--stories', 'tasks/features/$FID/stories.json', '--run-mode', 'autonomous'] },
  { questions: [question('pause-1', 'Which way?')] },
  ...(working ? [{ gate: 'work' }] : []),
  ...turnEndingWith('I need an answer.'),
];

const settingsFile = (rig: Rig): string => path.join(rig.home, 'settings.json');

for (const allowCommitPush of [true, false]) {
  test(`an update of an --autonomous plan cannot approve itself and may not commit (allowCommitPush ${allowCommitPush})`, async () => {
    const project = runProject('proj', {});
    atGate(project, 'F1');
    featureState(project, ['set', '--feature', 'F1', 'run-mode=autonomous']);
    const rig = await startRig({ stub: { script: replanScript() }, settings: { allowCommitPush }, projects: { proj: project } });
    try {
      await taken(rig.worker.port, 'F1', 'revise');
      const run = await told(rig, '/implement --resume F1');
      assert.match(stateOf(project, 'F1'), /^run-mode: interactive$/m);
      assert.equal((run as unknown as { env: { safetyAllow: unknown } }).env.safetyAllow, null, 'no consent to commit or push');
    } finally {
      await rig.dispose();
    }
  });
}

test('a slot that was given back at the gate stays given back when the gate is hidden again', async () => {
  const project = runProject('proj', { F2: {} });
  writeTask(project, 'F1');
  const rig = await startRig({ stub: { script: planScript() }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await taken(port, 'F1', 'plan');
    const run = await told(rig, '/implement F1');
    await eventually(() => (/plan-approved/.test(stateOf(project, 'F1')) ? true : undefined), 'F1 is being planned');
    await accepted(port, 'F1', 'stop');
    await until(port, 'F1', 'paused');
    await gone(run.pid);
    // As a terminal does.
    featureState(project, ['set', '--feature', 'F1', 'gate-shown=yes']);
    await slotsBecome(port, 0, 1);
    nextRuns(rig.stub, STAY);
    await queue(rig, 'proj', 'F2');
    await built(rig, 'F2');

    await taken(port, 'F1', 'revise');
    assert.deepEqual(await upNext(port), [['F1', 'plan', 1]]);
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 1 });
    assert.equal(rig.stub.runs().length, 2, 'the update waits for the slot');
  } finally {
    await rig.dispose();
  }
});

test('an update that cannot be queued leaves the gate shown', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const queueFile = path.join(rig.home, 'queue.json');
    fs.writeFileSync(queueFile, '{ broken');
    await conflict(port, 'F1', 'revise', /queue\.json/);
    assert.match(stateOf(project, 'F1'), /^gate-shown: yes$/m, 'refused before the gate is touched');

    fs.rmSync(queueFile);
    // The list can be read and not written: its lock cannot be taken.
    fs.writeFileSync(`${queueFile}.lock`, '');
    assert.equal((await post(port, 'F1', 'revise')).status, 500);
    assert.match(stateOf(project, 'F1'), /^gate-shown: yes$/m, 'put back');
    assert.equal(rig.stub.runs().length, 0);
  } finally {
    await rig.dispose();
  }
});

test('an answer that cannot restart its build is saved, the card says why, and a later answer tries again', async () => {
  const project = runProject('proj', { F1: {} });
  const asking = [...BUSY, { questions: [question('pause-1', 'Keep the old table?')] }, ...turnEndingWith('I need an answer.')];
  const rig = await startRig({ stub: { script: asking }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await gone(first.pid);
    await cardSaying(port, 'proj', 'F1', /^Question/);
    const before = fs.readFileSync(settingsFile(rig), 'utf8');
    fs.writeFileSync(settingsFile(rig), JSON.stringify({ ...JSON.parse(before), allowCommitPush: false }));

    assert.deepEqual(await answered(port, 'F1', { question: 'pause-1', option: 'a' }), gate(true, true, [], false, false));
    assert.match((await cardOf(port, 'proj', 'F1')).status, /not restarted: .*allowCommitPush/);

    fs.writeFileSync(settingsFile(rig), before);
    nextRuns(rig.stub, STAY);
    await answered(port, 'F1', { question: 'pause-1', option: 'b' });
    await told(rig, '/implement --resume F1', [first.pid]);
  } finally {
    await rig.dispose();
  }
});

for (const working of [false, true]) {
  test(`a planning run that asked before its gate is carried on once answered (${working ? 'answered while it works' : 'while it waits'})`, async () => {
    const project = runProject('proj', { F2: {} });
    writeTask(project, 'F1');
    const rig = await startRig({ stub: { script: asksBeforeGate(working) }, settings: { slots: 1 }, projects: { proj: project } });
    try {
      const { port } = rig.worker;
      await taken(port, 'F1', 'plan');
      const first = await told(rig, '/implement F1');
      await eventually(() => (/pause-1/.test(questionsText(project)) ? true : undefined), 'F1 has asked');
      if (!working) await cardSaying(port, 'proj', 'F1', /^Waiting on you$/);
      await queue(rig, 'proj', 'F2');
      nextRuns(rig.stub, STAY);
      await answered(port, 'F1', { question: 'pause-1', option: 'a' });
      if (working) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(rig.stub.inputClosed(first.pid), false, 'it is left to finish its turn');
        assert.equal(rig.stub.runs().length, 1);
        rig.stub.signal('work');
      }
      await told(rig, '/implement --resume F1', [first.pid]);
      assert.match(stateOf(project, 'F1'), /^run-mode: interactive$/m);
      assert.deepEqual(await slotsOf(port), { inUse: 1, total: 1 });
      assert.deepEqual(await upNext(port), [['F2', 'build', 1]], 'it kept its slot');
    } finally {
      await rig.dispose();
    }
  });
}

const questionsText = (project: string): string => {
  const file = path.join(project, 'tasks', 'features', 'F1', 'questions.json');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};

test('a Feature whose state cannot be read is not planned; a folder with no state is', async () => {
  const project = runProject('proj', {});
  for (const fid of ['F1', 'F2']) writeTask(project, fid);
  fs.mkdirSync(path.join(project, 'tasks', 'features', 'F1', 'feature-state.md'), { recursive: true });
  fs.mkdirSync(path.join(project, 'tasks', 'features', 'F2'), { recursive: true });
  const rig = await startRig({ stub: STAY, projects: { proj: project } });
  try {
    await conflict(rig.worker.port, 'F1', 'plan', /cannot be read/);
    assert.deepEqual(await upNext(rig.worker.port), []);
    await taken(rig.worker.port, 'F2', 'plan');
    await told(rig, '/implement F2');
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('a closed task and one that is not a Feature are not planned', async () => {
  const project = runProject('proj', {});
  for (const fid of ['F1', 'F2']) writeTask(project, fid);
  const change = (fid: string, from: RegExp, to: string): void =>
    fs.writeFileSync(taskFile(project, fid), fs.readFileSync(taskFile(project, fid), 'utf8').replace(from, to));
  change('F1', /^state: .*$/m, 'state: closed');
  change('F2', /^type: .*$/m, 'type: Story');
  const rig = await startRig({ stub: STAY, projects: { proj: project } });
  try {
    await conflict(rig.worker.port, 'F1', 'plan', /closed/);
    await conflict(rig.worker.port, 'F2', 'plan', /not a Feature/);
    assert.deepEqual(await upNext(rig.worker.port), []);
    assert.equal(rig.stub.runs().length, 0);
  } finally {
    await rig.dispose();
  }
});

test('a refused restart is said on a card that also shows a stuck story', async () => {
  const project = runProject('proj', { F1: { story: 'story S1: status=stuck title=Add alpha blockers= attempts=3' } });
  const asking = [...BUSY, { questions: [question('pause-1', 'Keep the old table?')] }, ...turnEndingWith('I need an answer.')];
  const rig = await startRig({ stub: { script: asking }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    await gone((await built(rig, 'F1')).pid);
    await cardSaying(port, 'proj', 'F1', /^Stuck/);
    fs.writeFileSync(settingsFile(rig), JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile(rig), 'utf8')), allowCommitPush: false }));
    await answered(port, 'F1', { question: 'pause-1', option: 'a' });
    assert.match((await cardOf(port, 'proj', 'F1')).status, /^Stuck · holds a slot · not restarted: .*allowCommitPush/);
  } finally {
    await rig.dispose();
  }
});

test('changing an old answer does not restart a build that failed by itself', async () => {
  const project = runProject('proj', { F1: {} });
  const file = path.join(project, 'tasks', 'features', 'F1', 'questions.json');
  fs.writeFileSync(file, JSON.stringify([{ ...question('q1', 'Which table name?'), answer: 'a' }]));
  // The unknown command makes the program fail on its own, with no question open.
  const rig = await startRig({ stub: { script: [...BUSY, { state: ['no-such-command'] }] }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    await gone((await built(rig, 'F1')).pid);
    await cardSaying(port, 'proj', 'F1', /^Stopped before it finished/);
    nextRuns(rig.stub, STAY);
    await answered(port, 'F1', { question: 'q1', option: 'b' });
    assert.match((await cardOf(port, 'proj', 'F1')).status, /^Stopped before it finished/);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});
