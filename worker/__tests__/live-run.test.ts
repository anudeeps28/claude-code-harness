// lib/live-run.ts with a stand-in adapter, so that each moment of a start and of an end can be held still
// (story 6j2Vj97wM9MgP5PR: AC2, AC5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEvent } from '../lib/agents/events.js';
import { controlsOf } from '../lib/control-view.js';
import { launchRun } from '../lib/live-run.js';
import type { Launch, LiveOptions } from '../lib/live-run.js';
import { readRuns, updateRun } from '../lib/runs-file.js';
import type { RunEntry } from '../lib/runs-file.js';
import { cleanup, tempHome } from './helpers.js';
import { eventually } from './queue-helpers.js';
import { runProject, saveFirstRun } from './run-helpers.js';

const RUN = '11111111-2222-4333-8444-555555555555';
const PID = 4242;

interface Fake {
  readonly options: LiveOptions;
  readonly home: string;
  readonly launch: Launch;
  // What happened, in the order it happened.
  starts: number;
  ends: number;
  forgot: number;
  lockedAtStart: boolean;
  // What the next calls of the program's end() answer; null once these are used up.
  answers: (string | null | Promise<string | null>)[];
  // What each of them leaves on that could not be proven to be the run's.
  leftOn: readonly string[];
  emit(event: AgentEvent): void;
  exit(): void;
  saved(): RunEntry | undefined;
  dispose(): void;
}

function fake(over: Partial<Launch> = {}, start?: () => never): Fake {
  const project = runProject('proj');
  const home = tempHome();
  let onEvent: (event: AgentEvent) => void = () => undefined;
  const options: LiveOptions = {
    home,
    publish: () => undefined,
    recorder: () => () => undefined,
    changed: () => undefined,
    ended: () => undefined,
    subscribe: () => () => undefined,
    retryMs: 20,
  };
  const adapter = {
    check: async () => ({ ok: true }),
    effectOf: () => ({ kind: 'none' }) as const,
    start: (_request: unknown, listener: (event: AgentEvent) => void) => {
      start?.();
      made.starts += 1;
      made.lockedAtStart = fs.existsSync(path.join(home, 'runs.json.lock'));
      onEvent = listener;
      return {
        pid: PID,
        send: () => undefined,
        finish: () => undefined,
        end: async () => {
          made.ends += 1;
          const why = made.answers.length === 0 ? null : await (made.answers.shift() as string | null | Promise<string | null>);
          return { why, leftOn: made.leftOn };
        },
      };
    },
  };
  const made: Fake = {
    options,
    home,
    launch: {
      project: { id: 'proj', path: project },
      fid: 'F1',
      prepared: { adapter, request: { cwd: project, sessionId: RUN, resume: false, env: {} }, settings: {} as never },
      seen: undefined,
      ownerStart: undefined,
      boot: 'boot-1',
      queued: undefined,
      room: () => true,
      forget: () => void (made.forgot += 1),
      ...over,
    },
    starts: 0,
    ends: 0,
    forgot: 0,
    lockedAtStart: false,
    answers: [],
    leftOn: [],
    emit: (event) => onEvent(event),
    exit: () => onEvent({ kind: 'ended', reason: 'finished', agent: 'orchestrator' }),
    saved: () => readRuns(home).find((r) => r.fid === 'F1'),
    dispose: () => cleanup(path.dirname(home), path.dirname(project)),
  };
  return made;
}

const state = (made: Fake) => [made.saved()?.state, made.saved()?.control, made.saved()?.left];

test('AC2 a start that finds no room starts no program', () => {
  const made = fake({ room: () => false });
  try {
    assert.throws(() => launchRun(made.options, made.launch), /another worker/);
    assert.equal(made.starts, 0, 'no program was started');
    assert.equal(made.saved(), undefined);
  } finally {
    made.dispose();
  }
});

test('AC2 a start whose Feature was saved by another meanwhile starts no program', () => {
  const made = fake();
  try {
    saveFirstRun(made.home, { project: 'proj', fid: 'F1', run: RUN, pid: 999, state: 'running' });
    assert.throws(() => launchRun(made.options, made.launch), /another worker/);
    assert.equal(made.starts, 0, 'no program was started');
    assert.equal(made.saved()?.pid, 999);
  } finally {
    made.dispose();
  }
});

test('AC2 the program is started in the one hold of runs.json that checks and saves it', () => {
  const made = fake();
  try {
    const before = Date.now();
    launchRun(made.options, made.launch);
    const by = made.saved()?.startedBy ?? 0;
    assert.ok(by >= before && by <= Date.now(), `the moment is saved with it, to tell a later process with its id apart: ${by}`);
    assert.equal(made.saved()?.boot, 'boot-1', 'and which start of the computer that was in');
    assert.equal(made.lockedAtStart, true);
    assert.equal(made.saved()?.pid, PID);
    assert.equal(fs.existsSync(path.join(made.home, 'runs.json.lock')), false);
    made.exit();
  } finally {
    made.dispose();
  }
});

test('AC2 a start that throws saves nothing and frees the lock', () => {
  const made = fake({}, () => {
    throw new Error('claude was not found');
  });
  try {
    assert.throws(() => launchRun(made.options, made.launch), /not found/);
    assert.equal(made.saved(), undefined);
    assert.equal(fs.existsSync(path.join(made.home, 'runs.json.lock')), false);
  } finally {
    made.dispose();
  }
});

test('AC2 a run that cannot be saved has its program ended and is refused', () => {
  const made = fake();
  try {
    // A folder where the temp file is written makes the write fail; the file itself reads as missing.
    fs.mkdirSync(path.join(made.home, `runs.json.${process.pid}.tmp`), { recursive: true });
    assert.throws(() => launchRun(made.options, made.launch));
    assert.deepEqual([made.starts, made.ends], [1, 1]);
    made.exit();
    assert.equal(made.forgot, 0);
  } finally {
    made.dispose();
  }
});

// The program has gone and what it left behind is still being ended when the button is pressed or the worker stops.
for (const [name, control] of [['Pause', 'pausing'], ['Park', 'parking']] as const) {
  for (const stop of [false, true]) {
    test(`AC5 ${name}${stop ? ' and a stop of the worker' : ''} while an ended program's leftovers are ended settles the run`, async () => {
      const made = fake();
      try {
        const live = launchRun(made.options, made.launch);
        let finish: (why: null) => void = () => undefined;
        made.answers = [new Promise<null>((resolve) => (finish = resolve))];
        made.exit();
        updateRun(made.home, made.saved() as RunEntry, { control });
        const halted = stop ? live.halt() : undefined;
        if (!stop) live.watch();
        finish(null);
        await halted;
        await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'the run is saved as ended');
        assert.deepEqual(state(made), ['ended', control === 'parking' ? 'parked' : 'paused', undefined]);
        assert.ok(made.forgot >= 1, 'the run is taken out of the list');
      } finally {
        made.dispose();
      }
    });
  }
}

const UNREAD = 'the process table could not be read';

test('AC5 a run that ended by itself and could not be settled is tried again by itself, and the card says why', async () => {
  const made = fake();
  try {
    launchRun(made.options, made.launch);
    let finish: (why: string) => void = () => undefined;
    made.answers = [UNREAD, new Promise<string>((resolve) => (finish = resolve))];
    made.exit();
    await eventually(() => (made.ends === 2 ? true : undefined), 'it is tried again');
    assert.deepEqual(state(made), ['running', undefined, UNREAD]);
    const card = controlsOf([made.launch.project], readRuns(made.home), [], new Set(['proj/F1'])).get('proj/F1');
    assert.deepEqual(card, { control: 'pausing', status: `Pausing · a process would not stop: ${UNREAD}` });
    finish(UNREAD);
    await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'it is settled once the table can be read');
    assert.deepEqual(state(made), ['ended', undefined, undefined]);
    assert.equal(made.forgot, 1);
  } finally {
    made.dispose();
  }
});

const LEFT_ON = ['node (process 1234)'];

// How a run ends: by itself, or by a control, with what it is then saved as.
for (const [name, control, saved] of [['by itself', undefined, undefined], ['by Pause', 'pausing', 'paused'], ['by Park', 'parking', 'parked']] as const) {
  test(`a program left on that may not be the run's is saved when it ends ${name}, and the run is settled at once`, async () => {
    const made = fake();
    try {
      // A second try would come long after the wait below.
      const live = launchRun({ ...made.options, retryMs: 60000 }, made.launch);
      made.leftOn = LEFT_ON;
      if (control === undefined) made.exit();
      else {
        updateRun(made.home, made.saved() as RunEntry, { control });
        await live.end();
      }
      await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'the run is saved as ended');
      assert.deepEqual([...state(made), made.ends, made.forgot], ['ended', saved, undefined, 1, 1]);
      assert.deepEqual(made.saved()?.leftOn, LEFT_ON);

      // The next start of the Feature: a new run, with nothing of the old one said.
      launchRun(made.options, { ...made.launch, seen: made.saved() });
      assert.equal(made.saved()?.state, 'running', 'companion: it has started again');
      assert.equal(made.saved()?.leftOn, undefined);
    } finally {
      made.dispose();
    }
  });
}

test('a run that leaves nothing on is saved without a word of it', async () => {
  const made = fake();
  try {
    launchRun(made.options, made.launch);
    made.exit();
    await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'the run is saved as ended');
    assert.equal(Object.hasOwn(made.saved() as RunEntry, 'leftOn'), false);
  } finally {
    made.dispose();
  }
});

test('AC5 a control pressed on a run that could not be settled ends it at once', async () => {
  const made = fake();
  try {
    const live = launchRun({ ...made.options, retryMs: 60000 }, made.launch);
    made.answers = [UNREAD];
    made.exit();
    await eventually(() => made.saved()?.left, 'why it is still there is saved');
    updateRun(made.home, made.saved() as RunEntry, { control: 'pausing', left: undefined });
    live.watch();
    await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'the run is saved as ended');
    assert.deepEqual(state(made), ['ended', 'paused', undefined]);
  } finally {
    made.dispose();
  }
});

test('AC5 a stop of the worker tries once more for a run that could not be settled, and no timer is left', async () => {
  const made = fake();
  try {
    const live = launchRun({ ...made.options, retryMs: 50 }, made.launch);
    made.answers = [UNREAD, UNREAD];
    made.exit();
    await eventually(() => made.saved()?.left, 'why it is still there is saved');
    await live.halt();
    assert.equal(made.ends, 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(made.ends, 2, 'nothing tries again after the stop');
    assert.deepEqual(state(made), ['running', undefined, UNREAD]);
  } finally {
    made.dispose();
  }
});

// An ending that fails under a pressed control, of a program that is still on or has already exited.
const PRESSES = [['Pause', 'pausing', 'paused'], ['Stop now', 'pausing', 'paused'], ['Park', 'parking', 'parked']] as const;
for (const [name, control, wanted] of PRESSES) {
  for (const exited of [false, true]) {
    test(`AC5 a ${name} of a run whose program ${exited ? 'has exited' : 'is on'} is tried again when its ending fails`, async () => {
      const made = fake();
      try {
        const live = launchRun({ ...made.options, retryMs: exited ? 200 : 20 }, made.launch);
        if (exited) {
          made.answers = [UNREAD];
          made.exit();
          await eventually(() => made.saved()?.left, 'why it is still there is saved');
        }
        let finish: (why: null) => void = () => undefined;
        made.answers = [UNREAD, new Promise<null>((resolve) => (finish = resolve))];
        const tried = made.ends;
        updateRun(made.home, made.saved() as RunEntry, { control, left: undefined });
        void live.end();
        await eventually(() => (made.ends === tried + 2 ? true : undefined), 'it is tried again');
        assert.deepEqual(state(made), ['running', control, UNREAD], 'the card keeps saying why');
        finish(null);
        await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'it is settled');
        assert.deepEqual(state(made), ['ended', wanted, undefined]);
      } finally {
        made.dispose();
      }
    });
  }
}

for (const [what, control] of [['that ended by itself', undefined], ['that was paused', 'pausing']] as const) {
  test(`the end of a run ${what} while runs.json cannot be used is saved once the file is put right`, async () => {
    const made = fake();
    const file = path.join(made.home, 'runs.json');
    try {
      const live = launchRun(made.options, made.launch);
      if (control !== undefined) updateRun(made.home, made.saved() as RunEntry, { control });
      const good = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, '{ "runs": [ ');
      if (control === undefined) made.exit();
      else void live.end();
      await eventually(() => (made.ends >= 3 ? true : undefined), 'it is tried again and again');
      assert.equal(made.forgot, 0, 'the run is not let go');
      fs.writeFileSync(file, good);
      await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'the end is saved');
      assert.deepEqual(state(made), ['ended', control === undefined ? undefined : 'paused', undefined]);
      await eventually(() => (made.forgot === 1 ? true : undefined), 'the run is let go');
    } finally {
      made.dispose();
    }
  });
}

test('AC5 never two endings at once', async () => {
  const made = fake();
  try {
    const live = launchRun(made.options, made.launch);
    let finish: (why: null) => void = () => undefined;
    made.answers = [new Promise<null>((resolve) => (finish = resolve))];
    made.exit();
    updateRun(made.home, made.saved() as RunEntry, { control: 'pausing' });
    const both = [live.end(), live.end()];
    live.watch();
    assert.equal(made.ends, 1, 'one ending is on');
    finish(null);
    await Promise.all(both);
    assert.deepEqual(state(made), ['ended', 'paused', undefined]);
  } finally {
    made.dispose();
  }
});

test('AC5 an ending that throws is tried again and leaves no rejection', async () => {
  const made = fake();
  try {
    const live = launchRun(made.options, made.launch);
    const failing = Promise.reject<string>(new Error(UNREAD));
    failing.catch(() => undefined);
    made.answers = [failing];
    updateRun(made.home, made.saved() as RunEntry, { control: 'pausing' });
    await live.end();
    await eventually(() => (made.saved()?.state === 'ended' ? true : undefined), 'it is settled');
    assert.deepEqual(state(made), ['ended', 'paused', undefined]);
  } finally {
    made.dispose();
  }
});

test('AC5 a press after a failed ending ends at once, and a stop of the worker leaves no timer', async () => {
  const made = fake();
  try {
    const live = launchRun({ ...made.options, retryMs: 60000 }, made.launch);
    made.answers = [UNREAD];
    updateRun(made.home, made.saved() as RunEntry, { control: 'pausing' });
    await live.end();
    updateRun(made.home, made.saved() as RunEntry, { control: 'parking', left: undefined });
    made.answers = [UNREAD];
    live.watch();
    await eventually(() => made.saved()?.left, 'it is ended at once, without waiting for a step');
    assert.equal(made.ends, 2);
    made.answers = [UNREAD];
    await live.halt();
    assert.equal(made.ends, 3);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(state(made), ['running', 'parking', UNREAD]);
  } finally {
    made.dispose();
  }
});

test('AC5 a stop of the worker does not leave the retry of a failed ending behind', async () => {
  const made = fake();
  try {
    const live = launchRun({ ...made.options, retryMs: 30 }, made.launch);
    made.answers = [UNREAD, UNREAD, UNREAD];
    updateRun(made.home, made.saved() as RunEntry, { control: 'pausing' });
    await live.end();
    await live.halt();
    const tried = made.ends;
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(made.ends, tried, 'nothing tries again after the stop');
  } finally {
    made.dispose();
  }
});
