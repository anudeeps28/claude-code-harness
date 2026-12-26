// A run whose turn ended without a written question shows as "Waiting on you" (story 6j2VjCQ6VxJ3M6gR: AC1, AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './helpers.js';
import { runEvents, runProject, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { accepted, AT_CODE, gone, newRun, PARKED_AT_CODE, PAUSED, until } from './control-helpers.js';
import { board, built, cardOf, cardSaying, eventually, NO_PR, queue, READY, runOf, STOPPED } from './queue-helpers.js';
import { featureState, openEvents, RUNNING_S1 } from './sse.js';
import { isAlive } from './stub.js';
import type { StubRun } from './stub.js';
import { backgroundTasks, emit, INIT, LIMIT_STATUS, limitResult, rateLimit, result, said, sessionState, STAY, subAgentSaid, turnEndingWith } from './turn-helpers.js';

const WAITING = 'Waiting on you';
const ASKS = 'Which database should I use, SQLite or Postgres?';

interface WaitingCard {
  readonly column: string;
  readonly status: string;
  readonly dot?: unknown;
  readonly lastMessage?: unknown;
  readonly control?: unknown;
  readonly readOnly?: unknown;
}

const cardFor = (port: number, fid: string): Promise<WaitingCard> => cardOf(port, 'proj', fid);

const waitingCard = (port: number, fid: string): Promise<WaitingCard> => cardSaying(port, 'proj', fid, WAITING);

// What the next program that starts will do.
const next = (rig: Rig, script: readonly unknown[]): void =>
  fs.writeFileSync(path.join(rig.stub.dir, 'stub.json'), JSON.stringify({ script }));

async function build(rig: Rig, fid: string, script: readonly unknown[]): Promise<StubRun> {
  next(rig, script);
  await queue(rig, 'proj', fid);
  return built(rig, fid);
}

const project = (...fids: readonly string[]): string => runProject('proj', Object.fromEntries(fids.map((fid) => [fid, { story: AT_CODE }])));

// The program is still there and may still be told more.
function stillOn(rig: Rig, run: StubRun): void {
  assert.ok(isAlive(run.pid), 'the program of the waiting run is alive');
  assert.equal(rig.stub.inputClosed(run.pid), false, 'its input is still open');
}

test('AC1 a turn that ended with a question and wrote no file is "Waiting on you" with the last message, process and slot kept', async () => {
  const rig = await startRig({ settings: { slots: 1 }, projects: { proj: project('F1', 'F2') } });
  const events = await openEvents(rig.worker.port);
  try {
    const port = rig.worker.port;
    const chatter = emit(subAgentSaid('I have read the files.'), rateLimit('allowed'));
    const run = await build(rig, 'F1', [{ claim: true }, { gate: 'turn' }, ...emit(INIT, sessionState('running'), said(ASKS)), ...chatter, ...emit(result(ASKS), sessionState('idle'))]);
    const working = await cardFor(port, 'F1');
    assert.equal(working.column, 'running');
    await queue(rig, 'proj', 'F2');
    rig.stub.signal('turn');

    const card = await waitingCard(port, 'F1');
    assert.deepEqual([card.column, card.dot, card.lastMessage], ['needsYou', 'ask', ASKS]);
    assert.deepEqual([card.control, card.readOnly], [null, false]);
    assert.equal(working.lastMessage, null, 'a card that is not waiting has no last message');
    stillOn(rig, run);
    const told = await eventually(
      () => events.parser.frames.find((f) => f.event === 'feature' && (f.data as { card: WaitingCard }).card.status === WAITING),
      'the event stream tells that F1 waits',
    );
    assert.equal((told.data as { card: WaitingCard }).card.lastMessage, ASKS);

    assert.equal((await cardSaying(port, 'proj', 'F2', READY)).column, 'upNext');
    assert.deepEqual((await board(port)).slots, { inUse: 1, total: 1 });
    assert.equal(runOf(rig, 'F2'), undefined, 'the waiting run holds the one slot');
    stillOn(rig, run);
  } finally {
    events.close();
    await rig.dispose();
  }
});

test('AC1 each run is asked to tell its session state, whatever the worker was given', async () => {
  const rig = await startRig({ env: { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '0' }, projects: { proj: project('F1') } });
  try {
    const run = await build(rig, 'F1', [STAY]);
    assert.equal(run.env.sessionStateEvents, '1');
  } finally {
    await rig.dispose();
  }
});

// A line the worker passes on to the stream, printed after others so that the test can tell it has read them.
const MARK = { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', message: 'mark' };

test('AC1 waiting needs the result and the idle state, in either order, also when the state is repeated', async () => {
  const rig = await startRig({ projects: { proj: project('F1', 'F2') } });
  try {
    const port = rig.worker.port;
    const SECOND = 'And which port?';
    const idle = emit(sessionState('idle'));
    const turn = (text: string) => emit(sessionState('running'), INIT, said(text));
    const notYet = async (fid: string) => {
      const card = await cardFor(port, fid);
      assert.deepEqual([card.column, card.lastMessage], ['running', null], `${fid}: ${card.status}`);
    };

    const first = await build(rig, 'F1', [
      { claim: true },
      { gate: 'one' }, ...turn(ASKS), ...emit(result(ASKS)),
      { gate: 'one-idle' }, ...idle, ...idle,
      { gate: 'two' }, ...turn(SECOND), ...emit(result(SECOND)),
      { gate: 'two-idle' }, ...idle,
      STAY,
    ]);
    const results = await rig.stream('proj', 'F1');
    const turns = (count: number) => eventually(() => (runEvents(results).filter((e) => e['kind'] === 'turn-ended').length === count ? true : undefined), `${count} turns of F1 have ended`);
    rig.stub.signal('one');
    await turns(1);
    await notYet('F1');
    rig.stub.signal('one-idle');
    assert.equal((await waitingCard(port, 'F1')).lastMessage, ASKS);
    // The idle state of the first turn says nothing of the second.
    rig.stub.signal('two');
    await turns(2);
    await notYet('F1');
    rig.stub.signal('two-idle');
    assert.equal((await waitingCard(port, 'F1')).lastMessage, SECOND);
    stillOn(rig, first);
    results.close();

    // The other order: idle, twice, then the result.
    const second = await build(rig, 'F2', [{ claim: true }, { gate: 'start' }, ...turn(ASKS), ...idle, ...idle, ...emit(MARK), { gate: 'result' }, ...emit(result(ASKS)), STAY]);
    const stream = await rig.stream('proj', 'F2');
    rig.stub.signal('start');
    await eventually(() => runEvents(stream).find((e) => e['kind'] === 'denied'), 'the lines before the result have arrived');
    await notYet('F2');
    rig.stub.signal('result');
    assert.equal((await waitingCard(port, 'F2')).lastMessage, ASKS);
    stillOn(rig, second);
    stream.close();
  } finally {
    await rig.dispose();
  }
});

test('AC1 a question written by questions.js gives one "Question" card and no waiting one', async () => {
  const folder = project('F1');
  const rig = await startRig({ projects: { proj: folder } });
  try {
    const port = rig.worker.port;
    const run = await build(rig, 'F1', [{ claim: true }, { gate: 'ask' }, ...turnEndingWith(ASKS)]);
    const option = (id: string, recommended: boolean) => ({ id, label: id, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'pick', skipIf: 'skip', recommended });
    const entry = { id: 'q1', text: 'Which database?', options: [option('a', true), option('b', false)] };
    const script = path.join(repoRoot, 'skills', 'implement', 'bin', 'questions.js');
    execFileSync(process.execPath, [script, 'add', '-', '--feature', 'F1', '--root', folder], { input: JSON.stringify(entry) });
    rig.stub.signal('ask');

    // As today: the run ends by itself and keeps its slot.
    await gone(run.pid);
    const card: WaitingCard = await cardSaying(port, 'proj', 'F1', 'Question · holds a slot');
    assert.deepEqual([card.column, card.dot, card.lastMessage], ['needsYou', 'ask', null]);
    const cards = (await board(port)).cards;
    assert.equal(cards.filter((c) => c.fid === 'F1').length, 1, 'one card for F1');
    assert.equal(cards.some((c) => c.status.startsWith(WAITING)), false);
  } finally {
    await rig.dispose();
  }
});

test('AC1 work still running in the background is not waiting, and a new turn ends the waiting', async () => {
  const rig = await startRig({ projects: { proj: project('F1') } });
  try {
    const port = rig.worker.port;
    const run = await build(rig, 'F1', [
      { claim: true },
      { gate: 'start' },
      // The turn is over and the program says it is idle, but a sub-agent is still at work.
      ...emit(sessionState('running'), INIT, backgroundTasks('local_agent'), said('I started an agent.'), result('I started an agent.'), sessionState('idle'), MARK),
      { gate: 'report' },
      ...emit(backgroundTasks()),
      ...turnEndingWith(ASKS),
      { gate: 'more' },
      ...emit(INIT, sessionState('running'), said('Carrying on.')),
      STAY,
    ]);
    const stream = await rig.stream('proj', 'F1');
    rig.stub.signal('start');
    await eventually(() => runEvents(stream).find((e) => e['kind'] === 'denied'), 'the first turn has ended, and the idle state is read');
    const busy = await cardFor(port, 'F1');
    assert.deepEqual([busy.column, busy.lastMessage], ['running', null]);
    assert.doesNotMatch(busy.status, /Waiting on you/);

    rig.stub.signal('report');
    const card = await waitingCard(port, 'F1');
    assert.equal(card.lastMessage, ASKS);
    stillOn(rig, run);

    rig.stub.signal('more');
    const again = await eventually(async () => {
      const now = await cardFor(port, 'F1');
      return now.column === 'running' ? now : undefined;
    }, 'F1 is in Running again');
    assert.equal(again.lastMessage, null);
    stream.close();
  } finally {
    await rig.dispose();
  }
});

// What a run does to the Feature before its turn ends.
const atPlanGate = (fid: string) => ({
  write: `tasks/features/${fid}/feature-state.md`,
  text: featureState([RUNNING_S1]).replace(/F1/g, fid).replace('plan-approved: yes', 'plan-approved: no'),
});

const logged = (fid: string, event: string) => ({
  append: `tasks/features/${fid}/progress.log`,
  text: `[harness] ts=2026-12-23T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #1"\n`,
});

test('AC4 a run at a plan gate, with its PR open or finished is never "Waiting on you"', async () => {
  const rig = await startRig({ projects: { proj: project('F1', 'F2', 'F3', 'F4') } });
  try {
    const port = rig.worker.port;
    // The companion: a turn that ends the same way, with nothing written, does wait.
    await build(rig, 'F1', [{ claim: true }, ...turnEndingWith(ASKS)]);
    await waitingCard(port, 'F1');

    const cases = [
      { fid: 'F2', leaves: atPlanGate('F2'), column: 'needsYou', status: /^Plan gate/ },
      { fid: 'F3', leaves: logged('F3', 'pr-opened'), column: 'inPr', status: /^PR #1$/ },
      { fid: 'F4', leaves: logged('F4', 'run-finished'), column: 'needsYou', status: new RegExp(`^${NO_PR}$`) },
    ];
    for (const c of cases) {
      const run = await build(rig, c.fid, [{ claim: true }, { gate: 'end-$FID' }, c.leaves, ...turnEndingWith(ASKS)]);
      const stream = await rig.stream('proj', c.fid);
      rig.stub.signal(`end-${c.fid}`);
      await eventually(() => runEvents(stream).find((e) => e['kind'] === 'turn-ended'), `the turn of ${c.fid} has ended`);
      const card: WaitingCard = await cardSaying(port, 'proj', c.fid, c.status);
      assert.deepEqual([card.column, card.lastMessage], [c.column, null], c.fid);
      // A run at a plan gate, with its PR or its finish ends as it did before.
      await gone(run.pid);
      stream.close();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC4 a paused run is never "Waiting on you": Pause and Park end a waiting run, and a pausing one is paused', async () => {
  const rig = await startRig({ projects: { proj: project('F1', 'F2', 'F3') } });
  try {
    const port = rig.worker.port;
    const waits = [{ claim: true }, ...turnEndingWith(ASKS)];

    const first = await build(rig, 'F1', waits);
    await waitingCard(port, 'F1');
    await accepted(port, 'F1', 'pause');
    const paused: WaitingCard = await until(port, 'F1', 'paused', PAUSED);
    assert.deepEqual([paused.column, paused.lastMessage], ['running', null]);
    await gone(first.pid);

    // Pause first, then the turn ends with nothing written: no step comes any more.
    const second = await build(rig, 'F2', [{ claim: true }, { gate: 'turn' }, ...turnEndingWith(ASKS)]);
    await eventually(() => (rig.stub.claimOutput(second.pid) === '' ? undefined : true), 'F2 is claimed');
    await accepted(port, 'F2', 'pause');
    rig.stub.signal('turn');
    const after: WaitingCard = await until(port, 'F2', 'paused', PAUSED);
    assert.deepEqual([after.column, after.lastMessage], ['running', null]);
    await gone(second.pid);

    next(rig, waits);
    await queue(rig, 'proj', 'F3');
    const third = await newRun(rig, 'F3');
    await waitingCard(port, 'F3');
    await accepted(port, 'F3', 'park');
    const parked: WaitingCard = await until(port, 'F3', 'parked', PARKED_AT_CODE);
    assert.deepEqual([parked.column, parked.lastMessage], ['upNext', null]);
    await gone(third.pid);
    assert.deepEqual((await board(port)).slots, { inUse: 2, total: 5 }, 'the parked one holds no slot');
  } finally {
    await rig.dispose();
  }
});

test('AC4 a turn that ended on the usage limit says so and is not "Waiting on you"', async () => {
  const rig = await startRig({ projects: { proj: project('F1') } });
  try {
    const port = rig.worker.port;
    const limit = 'Claude usage limit reached';
    const run = await build(rig, 'F1', [
      { claim: true },
      { gate: 'start' },
      ...emit(sessionState('running'), INIT, rateLimit('rejected'), said(limit), limitResult(limit), sessionState('idle')),
      STAY,
    ]);
    const stream = await rig.stream('proj', 'F1');
    rig.stub.signal('start');
    await eventually(() => runEvents(stream).find((e) => e['kind'] === 'turn-ended'), 'the turn has ended');
    const card: WaitingCard = await cardSaying(port, 'proj', 'F1', LIMIT_STATUS);
    assert.deepEqual([card.column, card.lastMessage], ['running', null]);
    stillOn(rig, run);
    stream.close();
  } finally {
    await rig.dispose();
  }
});

// A turn the usage limit ended, when nobody knows when it resets.
for (const [name, told] of [
  ['with no usage-limit event', []],
  ['with a rejected event that names no reset time', [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }]],
] as const) {
  test(`AC4 a turn the usage limit ended ${name} is "Waiting on you"`, async () => {
    const rig = await startRig({ projects: { proj: project('F1') } });
    try {
      const text = 'Claude usage limit reached';
      const run = await build(rig, 'F1', [{ claim: true }, ...emit(sessionState('running'), INIT, ...told, said(text), limitResult(text), sessionState('idle')), STAY]);
      const card = await waitingCard(rig.worker.port, 'F1');
      assert.deepEqual([card.column, card.lastMessage], ['needsYou', text]);
      stillOn(rig, run);
    } finally {
      await rig.dispose();
    }
  });
}

test('AC4 a turn that ends with a stuck story ends the program as before', async () => {
  const rig = await startRig({ projects: { proj: project('F1') } });
  try {
    const stuck = { write: 'tasks/features/F1/feature-state.md', text: featureState([RUNNING_S1.replace('status=running', 'status=stuck')]) };
    const run = await build(rig, 'F1', [{ claim: true }, stuck, ...turnEndingWith(ASKS)]);
    await gone(run.pid);
    const card: WaitingCard = await cardSaying(rig.worker.port, 'proj', 'F1', 'Stuck · holds a slot');
    assert.deepEqual([card.column, card.lastMessage], ['needsYou', null]);
  } finally {
    await rig.dispose();
  }
});

// What is written after the turn has ended, when the run already waits.
for (const [name, write, status] of [
  ['a question', (dir: string) => fs.writeFileSync(path.join(dir, 'questions.json'), JSON.stringify({ questions: [{ id: 'q1', text: 'Which?', options: [], answer: null }] })), /^Question/],
  ['a PR', (dir: string) => fs.appendFileSync(path.join(dir, 'progress.log'), logged('F1', 'pr-opened').text), /^PR #1$/],
  ['a plan gate', (dir: string) => fs.writeFileSync(path.join(dir, 'feature-state.md'), atPlanGate('F1').text), /^Plan gate/],
] as const) {
  test(`AC4 ${name} written after the turn has ended moves the card and ends the program`, async () => {
    const folder = project('F1');
    const rig = await startRig({ projects: { proj: folder } });
    try {
      const run = await build(rig, 'F1', [{ claim: true }, ...turnEndingWith(ASKS)]);
      await waitingCard(rig.worker.port, 'F1');
      write(path.join(folder, 'tasks', 'features', 'F1'));
      const card: WaitingCard = await cardSaying(rig.worker.port, 'proj', 'F1', status);
      assert.equal(card.lastMessage, null);
      await gone(run.pid);
    } finally {
      await rig.dispose();
    }
  });
}

test('AC1 a program that never tells its session state is closed at the end of its turn', async () => {
  const rig = await startRig({ projects: { proj: project('F1') } });
  try {
    const run = await build(rig, 'F1', [{ claim: true }, ...emit(INIT, said(ASKS), result(ASKS))]);
    await gone(run.pid);
    const card: WaitingCard = await cardSaying(rig.worker.port, 'proj', 'F1', STOPPED);
    assert.equal(card.lastMessage, null);
  } finally {
    await rig.dispose();
  }
});

test('AC2 a bad watchdogMinutes refuses the start and names it', async () => {
  const rig = await startRig({ projects: { proj: project('F1') } });
  try {
    fs.writeFileSync(path.join(rig.home, 'settings.json'), JSON.stringify({ claudePath: rig.stub.path, watchdogMinutes: 0 }));
    const reply = await rig.start('proj', 'F1');
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /watchdogMinutes/);
  } finally {
    await rig.dispose();
  }
});
