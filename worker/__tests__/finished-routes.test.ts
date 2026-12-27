// The two buttons' routes: a click answers only the question that was on the card (story 6jG5GQRCQP6Hc7H2: AC11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { asking, cardWhen, mergedFeature, named, press, waiter } from './finished-helpers.js';
import { branchPrs, feature } from './proof-helpers.js';
import { built, queue, runOf } from './queue-helpers.js';
import { runProject, startRig, writeFeature } from './run-helpers.js';

// How often `wanted` is a value somewhere in the saved JSON, whatever its shape.
function timesSaved(value: unknown, wanted: string): number {
  if (value === wanted) return 1;
  if (value === null || typeof value !== 'object') return 0;
  return Object.values(value).reduce<number>((sum, inner) => sum + timesSaved(inner, wanted), 0);
}

test('AC11 a click never answers another question', async () => {
  const project = runProject('proj', {});
  mergedFeature(project, 'B1', 'Feature 1', ['one-1']);
  waiter(project, 'F2', 'Dark mode', ['B1']);
  writeFeature(project, 'S8');
  branchPrs(project);
  const rig = await startRig({ stub: { hold: true }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const file = path.join(rig.home, 'finished.json');
    await queue(rig, 'proj', 'F2');
    const drawn = await asking(port, 'B1');
    const first = drawn.need?.ids[0] ?? '';

    // A story is written down between the card as drawn and the press.
    feature(project, 'B1', { stories: ['one-1', 'one-2'] });
    named(project, 'B1', 'Feature 1');
    const refused = await press(port, 'B1', 'finished', first);
    assert.equal(refused.status, 409, refused.text);
    assert.match(String((refused.json as { error?: unknown }).error), /\S/, 'it says why');
    assert.equal(fs.existsSync(file), false, 'no answer is saved');
    await queue(rig, 'proj', 'S8');
    await built(rig, 'S8');
    assert.equal(runOf(rig, 'F2'), undefined, 'nothing starts');

    const now = await cardWhen(port, 'B1', 'the card asks its new question', (c) => c.need?.kind === 'finished' && c.need.ids[0] !== first);
    const second = now.need?.ids[0] ?? '';
    assert.notEqual(second, first);
    const both = await Promise.all([press(port, 'B1', 'finished', second), press(port, 'B1', 'finished', second)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [202, 409], both.map((r) => r.text).join(' | '));
    assert.equal(timesSaved(JSON.parse(fs.readFileSync(file, 'utf8')), 'yes'), 1, 'one answer is saved');
  } finally {
    await rig.dispose();
  }
});
