// What the plan, answers, revise and approve routes refuse, and that a refusal changes nothing (story
// 6j2VjG4g28qV4rH2: AC2, AC6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postJson, request } from './helpers.js';
import { textOf } from './control-helpers.js';
import {
  answersOf, atGate, conflict, errorOf, planScript, route, sendAnswer, stateOf, taken, told,
} from './gate-helpers.js';
import { built, queue, queueFile } from './queue-helpers.js';
import { runProject, startRig, writeTask } from './run-helpers.js';

const ROUTES = ['plan', 'answers', 'revise', 'approve'] as const;

test('AC6 a plan is refused for a Feature that is already queued, running or planned', async () => {
  const project = runProject('proj', { F1: {} });
  for (const fid of ['F2', 'F3']) writeTask(project, fid);
  atGate(project, 'F4');
  const rig = await startRig({ stub: { script: [{ gate: 'never' }] }, settings: { slots: 1 }, projects: { proj: project } });
  try {
    const { port } = rig.worker;
    await conflict(port, 'F4', 'plan', /plan/i);
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await conflict(port, 'F1', 'plan', /running|already|approved|planned/i);
    await taken(port, 'F2', 'plan');
    await conflict(port, 'F2', 'plan', /already|up next|queue/i);
    await conflict(port, 'F2', 'approve', /\S/);
    assert.equal([...queueFile(rig.home).matchAll(/"F2"/g)].length, 1, 'F2 is listed once');
    assert.doesNotMatch(queueFile(rig.home), /"F4"/);
  } finally {
    await rig.dispose();
  }
});

test('AC6 a plan is refused while its planning run is on', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'F1');
  const rig = await startRig({ stub: { script: planScript('open') }, projects: { proj: project } });
  try {
    await taken(rig.worker.port, 'F1', 'plan');
    await told(rig, '/implement F1');
    await conflict(rig.worker.port, 'F1', 'plan', /running|already/i);
    await conflict(rig.worker.port, 'F1', 'approve', /\S/);
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('AC2 a bad answer is refused and nothing is written', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const before = textOf(project, 'F1', 'questions.json');
    const bad: ReadonlyArray<readonly [string, unknown, readonly number[]]> = [
      ['neither option nor custom', { question: 'q1' }, [400]],
      ['both', { question: 'q1', option: 'a', custom: 'x' }, [400]],
      ['an unknown option', { question: 'q1', option: 'zz' }, [400]],
      ['an empty custom answer', { question: 'q1', custom: '  ' }, [400]],
      ['a custom answer over 8 KB', { question: 'q1', custom: 'x'.repeat(8 * 1024 + 1) }, [400]],
      ['no question', { option: 'a' }, [400]],
      ['not JSON', '{ nope', [400]],
      ['an unknown question', { question: 'q9', option: 'a' }, [400, 404]],
    ];
    for (const [what, body, statuses] of bad) {
      const reply = await sendAnswer(port, 'F1', body);
      assert.ok(statuses.includes(reply.status), `${what}: ${reply.status} ${reply.text}`);
      assert.match(errorOf(reply), /\S/, `${what} says why`);
    }
    assert.equal(textOf(project, 'F1', 'questions.json'), before);

    const longest = 'y'.repeat(8 * 1024);
    const reply = await sendAnswer(port, 'F1', { question: 'q1', custom: longest });
    assert.equal(reply.status, 200, `8 KB is taken: ${reply.text}`);
    assert.deepEqual(answersOf(project, 'F1'), { q1: { custom: longest }, q2: null });
  } finally {
    await rig.dispose();
  }
});

test('AC2 the gate routes need the token, a known project and Feature, and POST', async () => {
  const project = runProject('proj', {});
  atGate(project, 'F1');
  const rig = await startRig({ projects: { proj: project } });
  try {
    const { port } = rig.worker;
    const state = stateOf(project, 'F1');
    const questions = textOf(project, 'F1', 'questions.json');
    const body = { question: 'q1', option: 'a' };
    for (const action of ROUTES) {
      const open = await request(port, 'POST', route('F1', action), { token: null });
      assert.equal(open.status, 401, `${action} without the token: ${open.text}`);
      for (const [what, url] of [['project', route('F1', action, 'nope')], ['Feature', route('F99', action)]] as const) {
        const reply = action === 'answers' ? await postJson(port, url, body) : await request(port, 'POST', url);
        assert.equal(reply.status, 404, `${action} on an unknown ${what}: ${reply.status} ${reply.text}`);
      }
      const got = await request(port, 'GET', route('F1', action));
      assert.equal(got.status, 405, `GET ${action}: ${got.text}`);
    }
    assert.deepEqual([stateOf(project, 'F1'), textOf(project, 'F1', 'questions.json')], [state, questions]);
  } finally {
    await rig.dispose();
  }
});
