// Demo step 2 (story 6j2Vj97wM9MgP5PR): Pause answers at once, and Paused comes when the step is saved (AC1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRig } from './run-helpers.js';
import { board, cardSaying } from './queue-helpers.js';
import { accepted, building, card, HOLDING, PAUSED, PAUSING_AT_CODE, running, saveStep, textOf, until, writeText } from './control-helpers.js';
import { isAlive } from './stub.js';

test('AC1 Pausing at once, Paused at the step line, nothing left', async () => {
  // F2 runs the same stand-in and is never paused: it shows that a step saved by itself ends nothing.
  const project = building(['F1', 'F2']);
  const rig = await startRig({ stub: { ...HOLDING, grandchild: true, witness: true }, projects: { proj: project } });
  try {
    const port = rig.worker.port;
    const [mine, other] = await running(rig, 'F1', 'F2');
    assert.ok(mine && other && mine.grandchildPid !== null);
    const answer = await accepted(port, 'F1', 'pause');
    assert.deepEqual([answer.status, answer.control], [PAUSING_AT_CODE, 'pausing']);
    const atOnce = await card(port, 'F1');
    assert.deepEqual([atOnce.status, atOnce.control], [PAUSING_AT_CODE, 'pausing']);
    assert.ok(isAlive(mine.pid), 'the step is still being finished');

    saveStep(project, 'F2', 'green');
    // Written after the step: once the board shows it, the worker has seen what came before.
    writeText(project, 'F2', 'questions.json', '[{"id":"q1","text":"Which?","answer":null}]');
    await cardSaying(port, 'proj', 'F2', 'Question');
    assert.ok(isAlive(mine.pid), 'another Feature\'s step ends nothing');
    assert.equal((await card(port, 'F1')).control, 'pausing');
    assert.doesNotMatch(textOf(project, 'F1', 'progress.log'), /event=step/);

    saveStep(project, 'F1', 'green');
    const paused = await until(port, 'F1', 'paused', PAUSED);
    assert.equal(paused.column, 'running', 'a paused build keeps its place in Running');
    assert.deepEqual([isAlive(mine.pid), isAlive(mine.grandchildPid)], [false, false], 'no claude process, nor a child of it');
    const line = /^\[harness\] ts=\S+ feature=F1 story=S1 event=step .*detail="[^"]*code/m.exec(textOf(project, 'F1', 'progress.log'));
    assert.ok(line, `the step line is in progress.log: ${textOf(project, 'F1', 'progress.log')}`);
    // By order: the line was in the log when the program was asked to end. Not on Windows: taskkill /F ends a program
    // without telling it, so the stand-in cannot record what it saw then.
    if (process.platform !== 'win32') assert.match(rig.stub.atEnd(mine.pid), / story=S1 event=step /, 'the line came before the end');
    assert.equal(paused.readOnly, false, 'a paused build is still the worker\'s');
    assert.equal(rig.stub.runs().length, 2, 'nothing was started again');

    assert.ok(isAlive(other.pid), 'the build that was not paused runs on');
    assert.equal((await card(port, 'F2')).control, null);
    assert.deepEqual((await board(port)).slots, { inUse: 2, total: 5 }, 'a paused build keeps its slot');
  } finally {
    await rig.dispose();
  }
});
