// A damaged pull-requests.json (story 6jG5GQHcrpg29Qp2: AC3): the warning goes once the file is made again, and damage
// done while the worker runs is logged and loses no answer it still has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askPrs, keepPrAnswersIn, prsWarnings } from '../lib/branch-prs.js';
import { cleanup, tempDir } from './helpers.js';
import { branchPrs, isolateHome, repo } from './proof-helpers.js';

isolateHome();

test('AC3 the warning about pull-requests.json goes once it is written again, and new damage loses no answer', async (t) => {
  const folder = repo();
  branchPrs(folder);
  const project = { id: 'proj', path: folder };
  const home = tempDir('worker-home-');
  const file = path.join(home, 'pull-requests.json');
  const branches = () => (JSON.parse(fs.readFileSync(file, 'utf8')) as { answers: { branch: string }[] }).answers.map((a) => a.branch).sort();
  const warn = t.mock.method(console, 'warn', () => undefined);
  fs.writeFileSync(file, 'not json {');
  keepPrAnswersIn(home);
  try {
    assert.match(prsWarnings().join('\n'), /pull-requests\.json/, 'companion: it is said');
    await askPrs(project, 'feature/a');
    assert.deepEqual(prsWarnings(), []);
    await askPrs(project, 'feature/b');
    fs.writeFileSync(file, 'damaged {');
    warn.mock.resetCalls();
    await askPrs(project, 'feature/c');
    assert.deepEqual(branches(), ['feature/a', 'feature/b', 'feature/c']);
    assert.match(warn.mock.calls.map((call) => String(call.arguments[0])).join('\n'), /pull-requests\.json.*cannot be read/);
  } finally {
    keepPrAnswersIn(null);
    cleanup(home, path.dirname(folder));
  }
});
