// The agents of the detail: the orchestrator and each sub-agent, with a state and what it is doing
// (story 6jFMvcxCQQRv25q2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BoardCard } from '../lib/board-types.js';
import type { Proof } from '../lib/proof.js';
import { runAgents } from '../lib/run-agents.js';
import { runState } from '../lib/run-state.js';
import type { RunSigns } from '../lib/run-state.js';
import type { Worker } from './helpers.js';
import { cleanAll, startOn } from './detail-helpers.js';
import { accepted, until } from './control-helpers.js';
import { BUSY, taken, WRITING } from './gate-helpers.js';
import { built, cardSaying, eventually, queue } from './queue-helpers.js';
import { claimFeature, runProject, saveFirstRun, startRig, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { runDetail, runRepo, saveStory, writeState, writeSteps } from './run-screen-helpers.js';
import type { AgentRow, State } from './run-screen-helpers.js';
import { answers, calls, INIT, pause, RUNNING_AT_CODE, savedRecords, stepProject, SUB } from './step-helpers.js';
import { turnEndingWith } from './turn-helpers.js';

const PENDING = 'status=pending';
const AT_CODE: State = { stories: ['status=running step=code', PENDING, PENDING] };
const ALWAYS = ['orchestrator', 'story-builder', 'suite-runner', 'story-reviewer'];

async function agentsOf(worker: Worker): Promise<readonly AgentRow[]> {
  const agents = (await runDetail(worker)).agents;
  assert.ok(Array.isArray(agents), 'the detail has agents');
  return agents;
}

const row = (agents: readonly AgentRow[], agent: string): AgentRow => {
  const found = agents.filter((a) => a.agent === agent);
  assert.equal(found.length, 1, `one row for ${agent}: ${JSON.stringify(agents)}`);
  return found[0]!;
};

const shown = (agents: readonly AgentRow[], agent: string) => [row(agents, agent).state, row(agents, agent).line];

async function onRepo(run: (folder: string, worker: Worker) => Promise<void>): Promise<void> {
  const folder = runRepo();
  const { worker, home } = await startOn(folder);
  try {
    await run(folder, worker);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
}

test("AC1 each agent's state and words", async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, AT_CODE);
    writeSteps(folder, [
      { agent: 'orchestrator', secondsAgo: 600 },
      { agent: 'story-builder', agentId: 'b1', story: 'S1', step: 'tests', secondsAgo: 500 },
      { agent: 'suite-runner', story: 'S1', step: 'red', secondsAgo: 260 },
      { agent: 'story-builder', agentId: 'b2', story: 'S1', step: 'code', secondsAgo: 2 },
    ]);
    const agents = await agentsOf(worker);
    assert.deepEqual(agents.map((a) => a.agent), ALWAYS);
    assert.deepEqual(agents.map((a) => a.name), ['Orchestrator', 'story-builder', 'suite-runner', 'story-reviewer']);
    assert.deepEqual(shown(agents, 'orchestrator'), ['live', 'handed off to story-builder']);
    assert.deepEqual(shown(agents, 'story-builder'), ['live', 'working · write the code']);
    assert.equal(row(agents, 'suite-runner').state, 'done');
    assert.match(row(agents, 'suite-runner').line, /^show them red · 4m [23]\ds ago$/);
    assert.deepEqual(shown(agents, 'story-reviewer'), ['todo', 'not used yet']);
  });
});

test('AC1 while only the suite-runner works, no other sub-agent is live', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { stories: ['status=running step=red', PENDING, PENDING] });
    writeSteps(folder, [{ agent: 'suite-runner', story: 'S1', step: 'red', secondsAgo: 2 }]);
    const agents = await agentsOf(worker);
    assert.deepEqual(agents.map((a) => a.agent), ALWAYS);
    assert.deepEqual(shown(agents, 'orchestrator'), ['live', 'handed off to suite-runner']);
    assert.deepEqual(shown(agents, 'suite-runner'), ['live', 'working · show them red']);
    assert.deepEqual(shown(agents, 'story-builder'), ['todo', 'not used yet']);
    assert.deepEqual(shown(agents, 'story-reviewer'), ['todo', 'not used yet']);
  });
});

test('AC1 the orchestrator at work itself, after its sub-agent has finished', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { stories: ['status=running step=commit', PENDING, PENDING] });
    writeSteps(folder, [
      { agent: 'story-builder', story: 'S1', step: 'code', secondsAgo: 120 },
      { agent: 'orchestrator', story: 'S1', step: 'commit', secondsAgo: 2 },
    ]);
    const agents = await agentsOf(worker);
    assert.deepEqual(shown(agents, 'orchestrator'), ['live', 'working · commit']);
    assert.equal(row(agents, 'story-builder').state, 'done');
    assert.match(row(agents, 'story-builder').line, /^write the code · 2m \d+s ago$/);
  });
});

test('AC1 two reviewers are one row; other sub-agents follow in the order they first worked', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { stories: ['status=running step=review', PENDING, PENDING] });
    writeSteps(folder, [
      { agent: 'prover', story: null, secondsAgo: 400 },
      { agent: 'fix-researcher', secondsAgo: 300 },
      { agent: 'prover', agentId: 'prover-2', secondsAgo: 200 },
      { agent: 'story-reviewer', agentId: 'v1', story: 'S1', step: 'review', secondsAgo: 4 },
      { agent: 'story-reviewer', agentId: 'v2', story: 'S1', step: 'review', secondsAgo: 2 },
    ]);
    const agents = await agentsOf(worker);
    assert.deepEqual(agents.map((a) => a.agent), [...ALWAYS, 'prover', 'fix-researcher']);
    assert.equal(row(agents, 'story-reviewer').name, 'story-reviewer × 2');
    assert.deepEqual(shown(agents, 'story-reviewer'), ['live', 'working · two reviews']);
    assert.equal(row(agents, 'prover').name, 'prover', 'two of one type, one after another, are one row');
  });
});

test('AC1 not started, idle and finished work', async () => {
  await onRepo(async (folder, worker) => {
    const subs = ALWAYS.slice(1);
    writeState(folder, { stories: [PENDING, PENDING, PENDING] });
    const before = await agentsOf(worker);
    assert.deepEqual(before.map((a) => a.agent), ALWAYS);
    for (const agent of subs) assert.deepEqual(shown(before, agent), ['todo', 'not started']);

    // Built in a terminal: no step is saved.
    writeState(folder, AT_CODE);
    const idle = await agentsOf(worker);
    for (const agent of subs) {
      assert.equal(row(idle, agent).line, 'idle');
      assert.notEqual(row(idle, agent).state, 'live', agent);
    }

    const stories = ['S1', 'S2', 'S3'].map((sid) => `status=committed commit=${saveStory(folder, sid)}`);
    writeState(folder, { phase: 'shipping', stories, log: ['event=pr-opened phase=shipping detail="PR #102"'] });
    writeSteps(folder, [
      { agent: 'story-builder', secondsAgo: 300 }, { agent: 'suite-runner', secondsAgo: 200 }, { agent: 'story-reviewer', secondsAgo: 100 },
    ]);
    const done = await agentsOf(worker);
    for (const agent of subs) assert.deepEqual(shown(done, agent), ['done', 'finished its work']);
    assert.notEqual(row(done, 'orchestrator').state, 'live');
  });
});

test('AC1 a run that waits for the person has no live agent, and a paused one says so', async () => {
  const script = [
    { claim: true },
    { emit: INIT },
    calls('t1', 'Bash', { command: 'echo one' }, SUB),
    answers('t1', 'one', false, SUB),
    ...turnEndingWith('Which way should I go?'),
    { gate: 'never' },
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: stepProject(RUNNING_AT_CODE) } });
  try {
    await queue(rig, 'proj', 'F1');
    await cardSaying(rig.worker.port, 'proj', 'F1', 'Waiting on you');
    await savedRecords(rig.projects[0]!, 1);
    const detail = await runDetail(rig.worker);
    assert.ok(detail.agents !== undefined && detail.featureLine !== undefined, 'the detail has agents and a featureLine');
    assert.equal(row(detail.agents!, 'orchestrator').state, 'ask');
    assert.deepEqual(detail.agents!.filter((a) => a.state === 'live'), []);
    assert.equal(detail.featureLine![1]!.state, 'ask', 'the story that waits');

    await accepted(rig.worker.port, 'F1', 'pause');
    await until(rig.worker.port, 'F1', 'paused');
    const paused = await runDetail(rig.worker);
    assert.equal(row(paused.agents!, 'orchestrator').line, 'paused');
    assert.deepEqual(paused.agents!.filter((a) => a.state === 'live'), []);
    assert.deepEqual(paused.featureLine!.filter((e) => e.state === 'live'), []);
  } finally {
    await rig.dispose();
  }
});

const ENDED_RUN = '11111111-2222-4333-8444-555555555555';
const SECOND = { parent_tool_use_id: 'toolu_agent2', subagent_type: 'suite-runner', agent_id: 'agent-2' };

async function building(script: readonly unknown[], before: (folder: string) => void, run: (rig: Rig) => Promise<void>): Promise<void> {
  const folder = stepProject(RUNNING_AT_CODE);
  before(folder);
  const rig = await startRig({ stub: { script: [{ claim: true }, { emit: INIT }, ...script, { gate: 'never' }] }, projects: { proj: folder } });
  try {
    await queue(rig, 'proj', 'F1');
    await built(rig, 'F1');
    await run(rig);
  } finally {
    await rig.dispose();
  }
}

// The detail once it shows what is waited for; the last one seen when it never does.
async function agentsWhen(worker: Worker, wanted: (agents: readonly AgentRow[]) => boolean): Promise<readonly AgentRow[]> {
  let agents = await agentsOf(worker);
  for (const end = Date.now() + 8000; !wanted(agents) && Date.now() < end; agents = await agentsOf(worker)) await pause(100);
  return agents;
}

test("AC1 a run of the worker's shows every sub-agent at work, from its first command on", async () => {
  const script = [
    calls('toolu_agent', 'Agent', { prompt: 'build' }),
    calls('toolu_agent2', 'Agent', { prompt: 'test' }),
    calls('t1', 'Bash', { command: 'echo one' }, SUB),
    calls('t2', 'Bash', { command: 'echo two' }, SECOND),
    { gate: 'back' },
    answers('t1', 'one', false, SUB),
    answers('toolu_agent', 'built'),
  ];
  await building(script, () => {}, async (rig) => {
    const both = await agentsWhen(rig.worker, (a) => a.filter((r) => r.state === 'live').length === 3);
    assert.deepEqual(shown(both, 'story-builder'), ['live', 'working · write the code']);
    assert.deepEqual(shown(both, 'suite-runner'), ['live', 'working · write the code']);
    assert.deepEqual(shown(both, 'orchestrator'), ['live', 'handed off to story-builder and suite-runner']);
    assert.deepEqual(shown(both, 'story-reviewer'), ['todo', 'not used yet']);

    rig.stub.signal('back');
    const one = await agentsWhen(rig.worker, (a) => row(a, 'story-builder').state === 'done');
    assert.equal(row(one, 'story-builder').state, 'done', 'it has answered: it is at work no longer');
    assert.deepEqual(shown(one, 'orchestrator'), ['live', 'handed off to suite-runner']);
  });
});

test('AC1 steps of an earlier run make no agent of this one live', async () => {
  const earlier = (folder: string) => writeSteps(folder, [{ agent: 'suite-runner', story: 'S1', step: 'red', run: 'earlier', secondsAgo: 30 }]);
  await building([], earlier, async (rig) => {
    const agents = await agentsWhen(rig.worker, (a) => row(a, 'orchestrator').state === 'live');
    assert.deepEqual(shown(agents, 'orchestrator'), ['live', 'working']);
    assert.equal(row(agents, 'suite-runner').state, 'done');
  });
});

test('AC1 a build that a terminal carries on has no saved steps of its own', async () => {
  const folder = runRepo();
  writeState(folder, AT_CODE);
  writeSteps(folder, [{ agent: 'story-builder', story: 'S1', step: 'code', run: ENDED_RUN, secondsAgo: 300 }]);
  const { worker, home } = await startOn(folder);
  try {
    // A run of the worker's that has ended; a terminal has claimed the Feature since and builds it on.
    saveFirstRun(home, { project: 'proj', fid: 'F1', run: ENDED_RUN, pid: 999999, startedBy: Date.now() - 3_600_000, owner: 999999, state: 'ended' });
    claimFeature(folder, 'terminal-session');
    const agents = await agentsOf(worker);
    assert.deepEqual(shown(agents, 'orchestrator'), ['live', 'working']);
    assert.equal(row(agents, 'story-builder').state, 'done');
    assert.equal(row(agents, 'suite-runner').line, 'idle', 'what a terminal does is not known');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('AC1 a resumed run that reviews again counts its own reviewers only', async () => {
  await onRepo(async (folder, worker) => {
    writeState(folder, { stories: ['status=running step=review', PENDING, PENDING] });
    const review = (agentId: string, run: string, secondsAgo: number) =>
      ({ agent: 'story-reviewer', agentId, story: 'S1', step: 'review', run, secondsAgo });
    writeSteps(folder, [review('v1', 'run-1', 90), review('v2', 'run-1', 80), review('v3', 'run-2', 4), review('v4', 'run-2', 2)]);
    assert.equal(row(await agentsOf(worker), 'story-reviewer').name, 'story-reviewer × 2');
  });
});

test('AC1 in a run that is stuck, a sub-agent in its first command is not one that was never used', () => {
  const agents = runAgents({
    steps: { agents: new Map(), rounds: new Map(), last: null, run: null },
    run: { merged: false, leftOut: false, inPr: false, moving: false, halted: 'no new step', asks: null },
    started: true, phase: 'coding', step: 'code', now: Date.now(),
    atWork: [{ agent: 'story-builder', agentId: 'agent-1' }], saved: { run: 'run-1', state: 'running' },
  });
  assert.deepEqual(shown(agents, 'orchestrator'), ['todo', 'no new step']);
  assert.deepEqual(shown(agents, 'story-builder'), ['todo', 'no new step']);
  assert.deepEqual(shown(agents, 'suite-runner'), ['todo', 'not used yet']);
});

const PLANNER = { parent_tool_use_id: 'toolu_plan', subagent_type: 'implement-planner-agent', agent_id: 'agent-p' };

test('AC1 a planning run the worker drives reads as working, with and without a sub-agent', async () => {
  const project = runProject('proj', {});
  writeTask(project, 'F1');
  const stories = JSON.stringify([{ id: 'S1', title: 'First story', state: 'OPEN', blockers: [] }]);
  const script = [
    ...BUSY,
    { write: 'tasks/features/$FID/stories.json', text: stories },
    { state: ['init', '--feature', '$FID', '--title', 'Planned feature', '--stories', 'tasks/features/$FID/stories.json'] },
    { gate: 'plan' },
    calls('toolu_plan', 'Agent', { prompt: 'plan' }),
    calls('t1', 'Bash', { command: 'echo one' }, PLANNER),
    { gate: 'never' },
  ];
  const rig = await startRig({ stub: { script }, projects: { proj: project } });
  try {
    await taken(rig.worker.port, 'F1', 'plan');
    assert.equal((await cardSaying(rig.worker.port, 'proj', 'F1', WRITING)).column, 'upNext');
    // 404 until the run has made the Feature's folder.
    await eventually(async () => ((await agentsOf(rig.worker).catch(() => [])).length > 0 ? true : undefined), 'the detail has its agents');

    const alone = await agentsOf(rig.worker);
    assert.deepEqual(shown(alone, 'orchestrator'), ['live', 'working']);

    rig.stub.signal('plan');
    const planning = await agentsWhen(rig.worker, (a) => a.some((r) => r.agent === 'implement-planner-agent' && r.state === 'live'));
    assert.deepEqual(shown(planning, 'orchestrator'), ['live', 'handed off to implement-planner-agent']);
    assert.deepEqual(shown(planning, 'implement-planner-agent'), ['live', 'working']);
    const line = (await runDetail(rig.worker)).featureLine!;
    assert.deepEqual(line.map((e) => e.state), ['todo', 'todo', 'gate', 'gate', 'gate'], 'no story reads as being built');
  } finally {
    await rig.dispose();
  }
});

test('AC1 a card in Up next is moving exactly while the worker drives a run of it', () => {
  // Its story and its dot say a build is on: in Up next neither counts.
  const card = {
    lane: 'upNext', control: null, need: null, dot: 'live', stale: false, stories: [{ sid: 'S1', title: 'a', bar: 'inProgress' }],
  } as unknown as BoardCard;
  const proof = { openPr: null, byLog: false, stories: [], there: [] } as unknown as Proof;
  const moving = (of: BoardCard, signs: RunSigns) => runState(of, proof, signs).moving;

  assert.equal(moving(card, { atWork: [] }), true, 'driven, with no sub-agent at work');
  assert.equal(moving(card, { atWork: [{ agent: 'story-builder', agentId: 'agent-1' }] }), true, 'driven, with one');
  assert.equal(moving(card, { atWork: null }), false, 'the worker drives none');
  assert.equal(moving(card, {}), false, 'nothing is known of a run');
  assert.equal(moving({ ...card, control: 'paused' }, { atWork: [] }), false, 'paused wins');
  assert.equal(moving({ ...card, need: { kind: 'planGate' } } as unknown as BoardCard, { atWork: [] }), false, 'what it asks wins');
});
