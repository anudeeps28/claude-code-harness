// GET and PUT /api/queue: the order of Up next, what is refused, and that it is kept (story 6j2VRh5Jr3ChMJM2: AC7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { request } from './helpers.js';
import { runProject, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { built, cardOf, finish, finishingScript, putQueue, queue, queueFile, queueItems, READY, runOf } from './queue-helpers.js';

const entry = (fid: string) => ({ project: 'proj', fid });
const order = async (port: number) => (await queueItems(port)).map((i) => [i.fid, i.position]);
const fileOrder = (home: string) => [...queueFile(home).matchAll(/"(F\d)"/g)].map((match) => match[1]);

// One slot: F1 builds, F2 and F3 wait in Up next, and either could start.
async function queuedRig(): Promise<Rig> {
  const projects = { proj: runProject('proj', { F1: {}, F2: {}, F3: {} }) };
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { slots: 1 }, projects });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    assert.equal(await queue(rig, 'proj', 'F2'), 1);
    assert.equal(await queue(rig, 'proj', 'F3'), 2, 'a new entry goes last');
    return rig;
  } catch (error) {
    await rig.dispose();
    throw error;
  }
}

test('AC6 a queue.json written without a kind is read as builds, and they start', async () => {
  const projects = { proj: runProject('proj', { F1: {} }) };
  // With allowCommitPush off the entry waits, so it can be read.
  const rig = await startRig({ stub: { script: finishingScript() }, settings: { allowCommitPush: false }, projects });
  try {
    const { port } = rig.worker;
    fs.writeFileSync(path.join(rig.home, 'queue.json'), JSON.stringify({ items: [entry('F1')] }));
    const listed = (await queueItems(port)) as ReadonlyArray<{ fid: string; kind?: unknown; position?: number }>;
    assert.deepEqual(listed.map((i) => [i.fid, i.kind, i.position]), [['F1', 'build', 1]]);

    fs.writeFileSync(path.join(rig.home, 'settings.json'), JSON.stringify({ claudePath: rig.stub.path }));
    assert.equal((await putQueue(port, { items: [entry('F1')] })).status, 200);
    await built(rig, 'F1');
  } finally {
    await rig.dispose();
  }
});

test('AC7 reorder, refuse, survive a restart', async () => {
  const rig = await queuedRig();
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const { port } = rig.worker;
    const listed = await queueItems(port);
    assert.deepEqual(listed.map((i) => [i.project, i.fid, i.position, i.reason]), [['proj', 'F2', 1, READY], ['proj', 'F3', 2, READY]]);

    const reply = await putQueue(port, { items: [entry('F3'), entry('F2')] });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual((reply.json as { items: { fid: string; position: number }[] }).items.map((i) => [i.fid, i.position]), [['F3', 1], ['F2', 2]]);
    const reordered = [['F3', 1], ['F2', 2]];
    assert.deepEqual(await order(port), reordered);
    assert.deepEqual(fileOrder(rig.home), ['F3', 'F2']);

    const refused: ReadonlyArray<readonly [string, number, unknown]> = [
      ['one entry missing', 409, { items: [entry('F2')] }],
      ['one entry too many', 409, { items: [entry('F2'), entry('F3'), entry('F1')] }],
      ['an entry twice', 409, { items: [entry('F2'), entry('F2')] }],
      ['another project', 409, { items: [entry('F2'), { project: 'nope', fid: 'F3' }] }],
      ['not JSON', 400, '{ not json'],
      ['no items', 400, {}],
    ];
    for (const [what, status, body] of refused) {
      const answer = await putQueue(port, body);
      assert.equal(answer.status, status, `${what}: ${answer.text}`);
    }
    assert.equal((await putQueue(port, { items: [entry('F2'), entry('F3')] }, null)).status, 401, 'the token is needed');
    assert.equal((await request(port, 'DELETE', '/api/queue')).status, 405);
    assert.deepEqual(await order(port), reordered, 'no refused request changed the order');

    // With allowCommitPush off nothing starts after the restart, so the order is all there is to see.
    const settings = path.join(rig.home, 'settings.json');
    const before = JSON.parse(fs.readFileSync(settings, 'utf8')) as object;
    fs.writeFileSync(settings, JSON.stringify({ ...before, allowCommitPush: false }));
    await rig.worker.stop();
    next = await rig.again();
    assert.deepEqual((await queueItems(next.port)).map((i) => [i.fid, i.position]), reordered);
    assert.deepEqual(fileOrder(rig.home), ['F3', 'F2']);
    assert.equal((await cardOf(next.port, 'proj', 'F3')).position, 1);
    assert.equal((await cardOf(next.port, 'proj', 'F2')).position, 2);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

test('AC1 a Feature already in Up next is refused, and is listed once', async () => {
  const rig = await queuedRig();
  try {
    const again = await rig.start('proj', 'F2');
    assert.equal(again.status, 409, again.text);
    assert.match(String((again.json as { error?: unknown }).error), /already|up next|queue/i);
    assert.deepEqual(await order(rig.worker.port), [['F2', 1], ['F3', 2]]);
    assert.deepEqual(fileOrder(rig.home), ['F2', 'F3']);
  } finally {
    await rig.dispose();
  }
});

test('AC7 the new order decides which starts first', async () => {
  const rig = await queuedRig();
  try {
    const reply = await putQueue(rig.worker.port, { items: [entry('F3'), entry('F2')] });
    assert.equal(reply.status, 200, reply.text);
    finish(rig, 'F1');
    await built(rig, 'F3');
    assert.equal(runOf(rig, 'F2'), undefined, 'the one now second waits');
    assert.deepEqual(await order(rig.worker.port), [['F2', 1]]);
  } finally {
    await rig.dispose();
  }
});
