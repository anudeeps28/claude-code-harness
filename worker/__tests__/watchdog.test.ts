// A run of the worker's with no new step for too long shows as stuck (story 6j2VjCQ6VxJ3M6gR: AC2, AC4). The limit
// is `watchdogMinutes` in settings.json; a test makes it a few seconds through the server's own timings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Waits } from '../lib/agents/claude.js';
import { startServer } from '../lib/server.js';
import { readRunSettings } from '../lib/settings.js';
import { limitMsOf, viewOf } from '../lib/watchdog.js';
import { createRunWatch } from '../lib/run-watch.js';
import type { AgentRun } from '../lib/agents/adapter.js';
import { cleanup, ownFolder, request, tempHome, useToken } from './helpers.js';
import { runProject } from './run-helpers.js';
import { board, cardOf, cardSaying, eventually } from './queue-helpers.js';
import { featureState, openEvents, RUNNING_S1, writeProjectsFile } from './sse.js';
import { aliveOf, makeStub } from './stub.js';
import type { StubRun } from './stub.js';
import {
  agentStarted, backgroundTasks, commandEnded, commandOfHelper, commandStarted, emit, helperCommandStarted, helpersListed, taskNotification, taskStarted, taskUpdated, INIT, LIMIT_STATUS, limitResult, rateLimit, result, RETRY, said, sessionState, STAY, turnEndingWith,
} from './turn-helpers.js';

const LIMIT_MS = 4000;
// Any whole number: a test that looks late sees more minutes. The count itself is pinned by the 34 minutes tests.
const STUCK = /^No new step for \d+ min$/;
const COMMAND = /^A command is still running( · no origin: .*)?$/;

// Far longer than the limit and than a slow machine needs to get the second run stuck.
const WINDOW_MS = 30000;
const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms));

interface StuckCard {
  readonly column: string;
  readonly status: string;
  readonly dot?: unknown;
  readonly stale?: unknown;
  readonly lastMessage?: unknown;
}

const running = (fids: readonly string[]) => Object.fromEntries(fids.map((fid) => [fid, { story: RUNNING_S1 }]));

// A worker in this process, the only way to shorten the limit.
async function shortLimit(fids: readonly string[], waits?: Waits) {
  const project = runProject('proj', running(fids));
  const stub = makeStub();
  const home = tempHome();
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path }));
  const server = await startServer({ home, port: 0, timings: { watchdogMs: LIMIT_MS, ...(waits === undefined ? {} : { waits }) } });
  useToken(server.port, home);
  return {
    project,
    stub,
    port: server.port,
    card: (fid: string): Promise<StuckCard> => cardOf(server.port, 'proj', fid),
    // Starts a build whose program does `script`.
    build: async (fid: string, script: readonly unknown[]): Promise<StubRun> => {
      fs.writeFileSync(path.join(stub.dir, 'stub.json'), JSON.stringify({ script }));
      const reply = await request(server.port, 'POST', `/api/features/proj/${fid}/start`);
      assert.equal(reply.status, 202, reply.text);
      return eventually(() => stub.runs().find((r) => stub.stdin(r).includes(`/implement --resume ${fid}"`)), `a build of ${fid} is started`);
    },
    dispose: async () => {
      await server.close();
      stub.dispose();
      cleanup(path.dirname(home), path.dirname(project));
    },
  };
}

const working = [...emit(INIT, sessionState('running'), said('Working on it.'))];

// Changes feature-state.md every half second for half a minute, and prints nothing.
const stateChanges = (fid: string): readonly unknown[] =>
  Array.from({ length: 60 }, (_, n) => [
    { pause: 500 },
    { write: `tasks/features/${fid}/feature-state.md`, text: featureState([RUNNING_S1.replace('attempts=1', `attempts=${n + 2}`).replace('step=code', `step=${n % 2 === 0 ? 'review' : 'code'}`)]).replace(/F1/g, fid) },
  ]).flat();

// Speaks for longer than the limit, marks the moment, says one more thing and then nothing.
const thenSilent: readonly unknown[] = [
  ...working,
  ...emit(rateLimit('allowed'), rateLimit('allowed_warning')),
  ...Array.from({ length: 12 }, (_, n) => [{ pause: 500 }, ...emit(said(`Still on it ${n}.`))]).flat(),
  { write: 'last-step', text: '' },
  ...emit(said('Last words.')),
  { gate: 'again' },
  ...emit(said('Back again.')),
  STAY,
];

test('AC2 a silent run is stuck after the limit; a changed feature-state.md, a running command, a retry and a waiting run are not', async () => {
  const worker = await shortLimit(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
  const events = await openEvents(worker.port);
  try {
    // A terminal build: its last activity is long past and the worker has no run of it.
    fs.writeFileSync(path.join(worker.project, 'tasks', 'features', 'F6', 'progress.log'), '[harness] ts=2026-12-10T10:00:00Z feature=F6 story=S1 event=story-started phase=coding\n');
    ownFolder(worker.project, 'feature/F6-live');
    await worker.build('F2', [...working, ...stateChanges('F2'), STAY]);
    await worker.build('F3', [...working, ...emit(commandStarted('toolu_long', 'npm test')), { gate: 'command' }, ...emit(commandEnded('toolu_long')), STAY]);
    await worker.build('F4', [...working, ...emit(RETRY), STAY]);
    await worker.build('F5', [...turnEndingWith('Which one?'), STAY]);
    // Last, so that all the others have been quiet for longer when it becomes stuck.
    const silent = await worker.build('F1', thenSilent);
    assert.equal((await worker.card('F1')).column, 'running', 'not stuck while it speaks');

    const stuck: StuckCard = await cardSaying(worker.port, 'proj', 'F1', STUCK);
    const quiet = Date.now() - fs.statSync(path.join(worker.project, 'last-step')).mtimeMs;
    assert.ok(quiet >= LIMIT_MS - 100, `stuck only once the limit has passed since the last step, not ${quiet} ms after it`);
    assert.deepEqual([stuck.column, stuck.dot, stuck.lastMessage], ['needsYou', 'stuck', null]);
    assert.deepEqual(await aliveOf([silent.pid]), [silent.pid], 'the program of the stuck run is alive');
    assert.equal(worker.stub.inputClosed(silent.pid), false, 'and may still be told more');
    await eventually(
      () => events.parser.frames.find((f) => f.event === 'feature' && STUCK.test((f.data as { card: StuckCard }).card.status)),
      'the event stream tells that F1 is stuck, with nothing on disk changed',
    );
    assert.deepEqual((await board(worker.port)).slots, { inUse: 5, total: 5 });

    for (const fid of ['F2', 'F3', 'F4']) {
      const card = await worker.card(fid);
      assert.equal(card.column, 'running', `${fid}: ${card.status}`);
      assert.doesNotMatch(card.status, /No new step/, fid);
    }
    assert.match((await worker.card('F4')).status, /^Retrying a request( · no origin: .*)?$/);
    await cardSaying(worker.port, 'proj', 'F3', COMMAND);
    assert.equal((await worker.card('F5')).status, 'Waiting on you', 'a waiting run is not turned into a stuck one');
    const terminal = await worker.card('F6');
    assert.deepEqual([terminal.column, terminal.stale], ['running', true], `a terminal build stays where it was: ${terminal.status}`);

    // The command is over and nothing follows: now it is silence.
    worker.stub.signal('command');
    await cardSaying(worker.port, 'proj', 'F3', STUCK);

    worker.stub.signal('again');
    await eventually(async () => ((await worker.card('F1')).column === 'running' ? true : undefined), 'a new step takes F1 back to Running');
  } finally {
    events.close();
    await worker.dispose();
  }
});

// Alone: another run that writes its state file would have the stream send every card again.
test('AC4 the event stream takes a stuck run back to Running at its next step', async () => {
  const worker = await shortLimit(['F1']);
  const events = await openEvents(worker.port);
  const sent = (): ReadonlyArray<{ readonly column: string; readonly card: StuckCard }> => events.parser.frames
    .flatMap((f) => (f.event === 'feature' ? [f.data as { fid: string; column: string; card: StuckCard }] : []))
    .filter((data) => data.fid === 'F1');
  try {
    await worker.build('F1', thenSilent);
    await eventually(() => sent().find((data) => STUCK.test(data.card.status)), 'the stream tells that F1 is stuck');
    const told = sent().length;
    worker.stub.signal('again');
    // From the run's own events: no file changes.
    const cleared = await eventually(() => sent().slice(told).find((data) => data.column === 'running'), 'the stream takes F1 back to Running');
    assert.doesNotMatch(cleared.card.status, /No new step/);
    assert.equal(cleared.card.dot, 'live');
  } finally {
    events.close();
    await worker.dispose();
  }
});

test('AC4 a usage-limit wait shows its own reason and is never stuck', async () => {
  const worker = await shortLimit(['F1', 'F2']);
  try {
    await worker.build('F1', [...working, ...emit(rateLimit('rejected')), STAY]);
    const limited: StuckCard = await cardSaying(worker.port, 'proj', 'F1', LIMIT_STATUS);
    assert.equal(limited.column, 'running');

    // The companion, quiet for a shorter time, becomes stuck: the limit has passed for the first one too.
    await worker.build('F2', [...working, STAY]);
    await cardSaying(worker.port, 'proj', 'F2', STUCK);
    const still = await worker.card('F1');
    assert.equal(still.column, 'running', still.status);
    assert.match(still.status, LIMIT_STATUS);
  } finally {
    await worker.dispose();
  }
});

test('AC4 a turn that ended on the usage limit waits for the reset, and only then is "Waiting on you"', async () => {
  const worker = await shortLimit(['F1', 'F2']);
  const events = await openEvents(worker.port);
  try {
    const text = 'Claude usage limit reached';
    const limit = rateLimit('rejected', WINDOW_MS / 1000);
    const resetsAt = limit.rate_limit_info.resetsAt * 1000;
    const run = await worker.build('F1', [...emit(sessionState('running'), INIT, limit, said(text), limitResult(text), sessionState('idle')), STAY]);
    await cardSaying(worker.port, 'proj', 'F1', LIMIT_STATUS);

    // The companion becomes stuck, so the watchdog's limit has passed for the first one too.
    await worker.build('F2', [...working, STAY]);
    await cardSaying(worker.port, 'proj', 'F2', STUCK);
    assert.match((await worker.card('F1')).status, LIMIT_STATUS);

    await sleep(Math.max(0, resetsAt - 5000 - Date.now()));
    const waiting: StuckCard = await cardSaying(worker.port, 'proj', 'F1', 'Waiting on you');
    assert.ok(Date.now() >= resetsAt - 100, 'not before the limit has reset');
    assert.deepEqual([waiting.column, waiting.dot, waiting.lastMessage], ['needsYou', 'ask', text]);
    assert.deepEqual(await aliveOf([run.pid]), [run.pid], 'the program is alive');
    assert.equal(worker.stub.inputClosed(run.pid), false, 'and may still be told more');
    await eventually(
      () => events.parser.frames.find((f) => f.event === 'feature' && (f.data as { card: StuckCard }).card.status === 'Waiting on you'),
      'the event stream tells that F1 waits, with nothing on disk changed',
    );
  } finally {
    events.close();
    await worker.dispose();
  }
});

test('AC2 only a shell command left after the turn: neither waiting nor stuck for the shell wait, then "Waiting on you"', async () => {
  const worker = await shortLimit(['F1', 'F2'], { shellMs: WINDOW_MS, quietMs: 60000 });
  try {
    const text = 'The server is up. What next?';
    const run = await worker.build('F1', [
      ...emit(sessionState('running'), INIT, backgroundTasks('local_bash'), said(text)),
      // Under tasks/, so that the project stays a clean checkout and F2 may start.
      { write: 'tasks/turn-over', text: '' },
      ...emit(result(text), sessionState('idle')),
      STAY,
    ]);
    await worker.build('F2', [...working, STAY]);
    await cardSaying(worker.port, 'proj', 'F2', STUCK);
    const busy = await worker.card('F1');
    assert.deepEqual([busy.column, busy.lastMessage], ['running', null], busy.status);
    assert.doesNotMatch(busy.status, /No new step|Waiting on you/);

    const turnOverAt = fs.statSync(path.join(worker.project, 'tasks', 'turn-over')).mtimeMs;
    await sleep(Math.max(0, turnOverAt + WINDOW_MS - 5000 - Date.now()));
    const waiting: StuckCard = await cardSaying(worker.port, 'proj', 'F1', 'Waiting on you');
    const waited = Date.now() - turnOverAt;
    assert.ok(waited >= WINDOW_MS - 100, `only after the shell wait, not ${waited} ms after the turn`);
    assert.deepEqual([waiting.column, waiting.lastMessage], ['needsYou', text]);
    assert.deepEqual(await aliveOf([run.pid]), [run.pid], 'the program is alive');
    assert.equal(worker.stub.inputClosed(run.pid), false, 'its input is not closed');
    assert.deepEqual((await board(worker.port)).slots, { inUse: 2, total: 5 });
  } finally {
    await worker.dispose();
  }
});

test('AC2 a silent helper agent is stuck; with its own command running it is not', async () => {
  const worker = await shortLimit(['F1', 'F2']);
  try {
    await worker.build('F2', [...working, ...emit(agentStarted('toolu_sub_1'), helperCommandStarted('toolu_helper', 'npm test')), STAY]);
    // Started last: once it is stuck, the other has been quiet for longer.
    await worker.build('F1', [...working, ...emit(agentStarted('toolu_sub_1')), STAY]);
    const stuck: StuckCard = await cardSaying(worker.port, 'proj', 'F1', STUCK);
    assert.deepEqual([stuck.column, stuck.dot], ['needsYou', 'stuck']);
    await cardSaying(worker.port, 'proj', 'F2', COMMAND);
    assert.equal((await worker.card('F2')).column, 'running');
  } finally {
    await worker.dispose();
  }
});

test('AC2 the command of a background helper outlives the orchestrator\'s turn', async () => {
  const worker = await shortLimit(['F1']);
  try {
    await worker.build('F1', [
      ...working,
      ...emit(backgroundTasks('local_agent'), helperCommandStarted('toolu_helper', 'npm test'), result('An agent is at it.'), sessionState('idle')),
      STAY,
    ]);
    await cardSaying(worker.port, 'proj', 'F1', COMMAND);
    assert.equal((await worker.card('F1')).column, 'running');
  } finally {
    await worker.dispose();
  }
});

test('AC2 a turn that starts after a long wait is a step, not silence', async () => {
  const worker = await shortLimit(['F1']);
  try {
    await worker.build('F1', [...turnEndingWith('Which one?'), { gate: 'more' }, ...emit(sessionState('running'), INIT), STAY]);
    await cardSaying(worker.port, 'proj', 'F1', 'Waiting on you');
    await sleep(LIMIT_MS + 1000);
    worker.stub.signal('more');
    const card: StuckCard = await eventually(async () => {
      const now = await worker.card('F1');
      return now.status === 'Waiting on you' ? undefined : now;
    }, 'the new turn ends the waiting');
    assert.equal(card.column, 'running', card.status);
  } finally {
    await worker.dispose();
  }
});

test('AC2 the minutes shown are those since the last step, and the limit is the setting\'s', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const status = { turnOver: false, tellsIdle: true, settled: false, commandRunning: false, retryUntil: null, limit: null, context: null };
  const activity = { lastStepAt: now - 34 * 60 * 1000, running: new Map<string, string>(), lastMessage: '' };
  assert.deepEqual(viewOf({ status, activity, filesAt: 0, limitMs: 30 * 60 * 1000, now }), { kind: 'stuck', minutes: 34 });

  const home = tempHome();
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ watchdogMinutes: 45 }));
    assert.equal(limitMsOf(readRunSettings(home)), 2700000);
    assert.equal(limitMsOf(readRunSettings(home), 4000), 4000);
  } finally {
    cleanup(path.dirname(home));
  }
});

// What a helper left behind when it is gone excuses no silence; nor does background work that is no shell command.
for (const [name, script] of [
  ['the command of a helper whose own call has its result', [agentStarted('toolu_sub_1'), helperCommandStarted('toolu_helper', 'npm test'), commandEnded('toolu_sub_1')]],
  ['the command of a background helper that is no longer listed', [helpersListed('agent-sub-1'), helperCommandStarted('toolu_helper', 'npm test'), helpersListed()]],
  ['background work of an unknown type', [backgroundTasks('local_something'), result('Left something on.'), sessionState('idle')]],
] as const) {
  test(`AC2 ${name} is silence`, async () => {
    const worker = await shortLimit(['F1']);
    try {
      await worker.build('F1', [...working, ...emit(...script), STAY]);
      await cardSaying(worker.port, 'proj', 'F1', STUCK);
    } finally {
      await worker.dispose();
    }
  });
}

test('AC2 the time the computer was asleep is no silence; a late look changes nothing', (t) => {
  const MINUTE = 60 * 1000;
  let now = Date.parse('2026-12-23T12:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const agent = { helperGone: () => false } as unknown as AgentRun;
  const watch = createRunWatch({
    project: { id: 'proj', path: path.join(tempHome(), 'none') }, fid: 'F1', limitMs: 30 * MINUTE,
    subscribe: () => () => undefined, changed: () => undefined, agent: () => agent, effectOf: () => ({ kind: 'none' }),
  });
  try {
    // Looked at late, but not by more than a minute, for 34 minutes.
    for (let n = 0; n < 34; n += 1) {
      now += MINUTE;
      watch.view();
    }
    assert.deepEqual(watch.view(), { kind: 'stuck', minutes: 34 });
    now += 170 * MINUTE;
    assert.deepEqual(watch.view(), { kind: 'stuck', minutes: 34 }, 'the sleep is not counted');
  } finally {
    watch.stop();
  }
});

// As a real run prints a helper: listed, its Agent call answered at once ("launched"), the turn over with no idle
// state, and only then the helper's command.
const launched = (call: string, ...listed: readonly string[]) => [
  agentStarted(call), helpersListed(...listed), taskStarted(listed[listed.length - 1] as string, call), commandEnded(call),
];

test('AC2 a background helper is there after its launch result, and gone once its end is told', async () => {
  const worker = await shortLimit(['F1']);
  try {
    await worker.build('F1', [
      ...working,
      ...emit(...launched('toolu_sub_1', 'agent-sub-1'), result('An agent is at it.'), helperCommandStarted('toolu_helper', 'npm test')),
      { gate: 'end' },
      // It ends, and its command never has a result.
      ...emit(taskUpdated('agent-sub-1')),
      STAY,
    ]);
    await cardSaying(worker.port, 'proj', 'F1', COMMAND);
    assert.equal((await worker.card('F1')).column, 'running');
    worker.stub.signal('end');
    await cardSaying(worker.port, 'proj', 'F1', STUCK);
  } finally {
    await worker.dispose();
  }
});

test('AC2 of two helpers only the command of the one that is gone excuses no silence', async () => {
  const worker = await shortLimit(['F1']);
  try {
    await worker.build('F1', [
      ...working,
      ...emit(
        ...launched('toolu_a', 'agent-a'), ...launched('toolu_b', 'agent-a', 'agent-b'), result('Two agents are at it.'),
        commandOfHelper('toolu_cmd_a', 'toolu_a', 'agent-a'), commandOfHelper('toolu_cmd_b', 'toolu_b', 'agent-b'),
        taskNotification('agent-a'),
      ),
      { gate: 'answer' },
      ...emit(commandEnded('toolu_cmd_b')),
      STAY,
    ]);
    // The other one's command is still running.
    await cardSaying(worker.port, 'proj', 'F1', COMMAND);
    worker.stub.signal('answer');
    await cardSaying(worker.port, 'proj', 'F1', STUCK);
  } finally {
    await worker.dispose();
  }
});
