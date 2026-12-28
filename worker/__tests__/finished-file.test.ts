// Where the person's answer is kept: <home>/finished.json, written by a click only (story 6jG5GQRCQP6Hc7H2: AC12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askCard, asking, mergedFeature, press, sayYes, waiter } from './finished-helpers.js';
import { request } from './helpers.js';
import { branchPrs, stateFile } from './proof-helpers.js';
import { built, eventually, runOf } from './queue-helpers.js';
import { runProject, startRig, writeFeature } from './run-helpers.js';

// Everything a project's files or a run can write to say that B1 is finished.
function claimFinished(project: string): void {
  const state = stateFile(project, 'B1');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('gate-shown: yes', 'gate-shown: yes\nfinished: yes'));
  const dir = path.dirname(state);
  fs.appendFileSync(path.join(dir, 'progress.log'), '[harness] ts=2026-12-10T10:00:00Z feature=B1 event=finished phase=shipping\n');
  const claim = JSON.stringify({ project: 'proj', fid: 'B1', answer: 'yes' });
  fs.writeFileSync(path.join(dir, 'finished.json'), claim);
  fs.writeFileSync(path.join(project, 'tasks', 'finished.json'), claim);
}

test('AC12 the answer lasts, and only a click writes it', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  writeFeature(project, 'S8');
  branchPrs(project);
  claimFinished(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  let next: Awaited<ReturnType<typeof rig.again>> | undefined;
  try {
    const file = path.join(rig.home, 'finished.json');
    const asked = await asking(rig.worker.port, 'B1');
    const need = asked.need?.ids[0] ?? '';
    assert.equal(fs.existsSync(file), false, 'what the project claims writes nothing');
    await sayYes(rig.worker.port, 'B1');
    const saved = fs.readFileSync(file, 'utf8');
    assert.match(saved, /"yes"/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    await rig.worker.stop();
    next = await rig.again();
    const { port } = next;
    const start = async (fid: string) => {
      const reply = await request(port, 'POST', `/api/features/proj/${fid}/start`);
      assert.equal(reply.status, 202, reply.text);
    };
    assert.equal(fs.readFileSync(file, 'utf8'), saved, 'the answer is there after a restart');
    assert.notEqual((await askCard(port, 'B1')).need?.kind, 'finished', 'and is not asked again');

    fs.writeFileSync(file, '{ not json');
    await start('F2');
    await start('S8');
    await built(rig, 'S8');
    assert.equal(runOf(rig, 'F2'), undefined, 'no Feature starts on a file that cannot be read');
    await eventually(async () => {
      const reply = await request(port, 'GET', '/api/board');
      return (reply.json as { warnings: string[] }).warnings.some((w) => w.includes('finished.json')) ? true : undefined;
    }, 'the board warns about finished.json');
    const click = await press(port, 'B1', 'finished', need);
    assert.equal(click.status, 500, click.text);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', 'it is not overwritten');

    fs.writeFileSync(file, saved);
    // A change of the list: the scheduler looks again.
    const items = [{ project: 'proj', fid: 'F2' }];
    const body = JSON.stringify({ items });
    await request(port, 'PUT', '/api/queue', { headers: { 'content-type': 'application/json' }, body });
    await built(rig, 'F2');
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});
