// After its PR opens a run still follows the suites only CI can run (`ci-owed:` in feature-state.md) until it logs
// `run-finished`: until then the worker neither ends it nor gives its slot away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../lib/server.js';
import { accepted, gone, newRun } from './control-helpers.js';
import { answered, nextRuns, question, slotsOf, told } from './gate-helpers.js';
import { cleanup, request, tempHome, useToken } from './helpers.js';
import { built, cardSaying, eventually, queue } from './queue-helpers.js';
import { runProject, startRig } from './run-helpers.js';
import { RUNNING_S1, writeProjectsFile } from './sse.js';
import { makeStub } from './stub.js';
import { backgroundTasks, emit, INIT, result, said, sessionState, STAY, turnEndingWith } from './turn-helpers.js';

const featureFile = (project: string, fid: string, name: string) => path.join(project, 'tasks', 'features', fid, name);

const owe = (project: string, fid: string) => fs.appendFileSync(featureFile(project, fid, 'feature-state.md'), 'ci-owed: e2e = E2E (Node 20)\n');

const line = (fid: string, event: string) => `[harness] ts=2026-12-23T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #1"\n`;

const opened = (fid: string) => ({ append: `tasks/features/${fid}/progress.log`, text: line(fid, 'pr-opened') });

test('a run that waits for CI after its PR is not ended until it has finished', async () => {
  const project = runProject('proj', { F1: { story: RUNNING_S1 }, F2: { story: RUNNING_S1 } });
  owe(project, 'F1');
  const text = 'Waiting for CI.';
  const script = [
    { append: 'tasks/features/$FID/progress.log', text: line('$FID', 'pr-opened') },
    ...emit(sessionState('running'), INIT, backgroundTasks('local_bash'), said(text), result(text), sessionState('idle')),
    STAY,
  ];
  const stub = makeStub({ script });
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const server = await startServer({ home, port: 0, timings: { waits: { shellMs: 600000, quietMs: 300 } } });
  try {
    useToken(server.port, home);
    const start = async (fid: string) => {
      assert.equal((await request(server.port, 'POST', `/api/features/proj/${fid}/start`)).status, 202);
      return eventually(() => stub.runs().find((r) => stub.stdin(r.pid).includes(`/implement --resume ${fid}"`)), `${fid} is built`);
    };
    const closed = (pid: number) => eventually(() => (stub.inputClosed(pid) ? true : undefined), 'the input is closed');
    const waits = await start('F1');
    await cardSaying(server.port, 'proj', 'F1', 'PR #1');
    // The companion, started later: the same turn with nothing left to CI is ended.
    const owesNothing = await start('F2');
    await closed(owesNothing.pid);
    assert.equal(stub.inputClosed(waits.pid), false, 'the run that waits for CI goes on');

    fs.appendFileSync(featureFile(project, 'F1', 'progress.log'), line('F1', 'run-finished'));
    await closed(waits.pid);
  } finally {
    await server.close();
    stub.dispose();
    cleanup(path.dirname(home), path.dirname(project));
  }
});

test('the answer to a CI question asked after the PR restarts the run in the slot it kept', async () => {
  const project = runProject('proj');
  owe(project, 'F1');
  const asks = 'The CI check never appeared.';
  const script = [{ claim: true }, opened('F1'), { questions: [question('pause-1', asks)] }, ...turnEndingWith(asks)];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await gone(first.pid);
    await cardSaying(port, 'proj', 'F1', 'Question · holds a slot');
    assert.deepEqual(await slotsOf(port), { inUse: 1, total: 5 });
    nextRuns(rig.stub, { script: [{ claim: true }, STAY] });
    await answered(port, 'F1', { question: 'pause-1', option: 'a' });
    await told(rig, '/implement --resume F1', [first.pid]);
  } finally {
    await rig.dispose();
  }
});

test('a run stopped while CI owes a suite is Paused on its PR card, and Resume carries it on', async () => {
  const project = runProject('proj');
  owe(project, 'F1');
  const rig = await startRig({ stub: { script: [{ claim: true }, opened('F1'), STAY] }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await queue(rig, 'proj', 'F1');
    const first = await built(rig, 'F1');
    await cardSaying(port, 'proj', 'F1', 'PR #1');
    await accepted(port, 'F1', 'stop');
    await gone(first.pid);
    const card = await cardSaying(port, 'proj', 'F1', 'PR #1 · Paused');
    assert.equal(card.column, 'inPr');
    await accepted(port, 'F1', 'resume');
    await newRun(rig, 'F1', [first.pid]);
  } finally {
    await rig.dispose();
  }
});
