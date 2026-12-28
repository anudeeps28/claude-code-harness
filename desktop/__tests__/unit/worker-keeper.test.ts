// @vitest-environment node
// What the app does with its worker. The port, the processes, the clock and the sleep signals are the test's
// own: nothing is connected to, started or ended, and no settings file is read. The one exception is the last test,
// which asks a real server on a free port.
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readKey } from '../../lib/main/worker-key.js';
import { createWorkerProof } from '../../lib/main/worker-proof.js';
import { createWorkerKeeper, type KeeperState } from '../../lib/main/worker-keeper.js';
import type { Probe } from '../../lib/main/worker-probe.js';
import type { LogFacts } from '../../lib/main/log.js';
import { PortVariableError } from '../../lib/main/worker-port.js';
import type { WorkerEnd, WorkerProcess } from '../../lib/main/worker-process.js';
import { FalseClock, sleepSignals } from './support/false-clock.js';
import { healthBody, KEY, newSession, pathOf } from './support/prover.js';

const PORT = 4000;
const at = (port: number) => `http://127.0.0.1:${port}`;

// One start of the app's own worker.
interface Own {
  readonly port: number;
  readonly startedAt: number;
  alive: boolean;
  answer: Probe;
  // Set: a stop is only recorded, and the test says when it ends.
  hold: boolean;
  readonly stops: number[];
  readonly exit: (code: number | null, lastError?: string, more?: Partial<WorkerEnd>) => void;
}

// One event the keeper handed to the log.
interface Recorded { readonly event: string; readonly facts: LogFacts; readonly error: string | undefined }

function world(options: { readonly mayStart?: boolean } = {}) {
  const clock = new FalseClock();
  const made: Own[] = [];
  const asked: { readonly port: number; readonly limit: number }[] = [];
  const states: KeeperState[] = [];
  const records: Recorded[] = [];
  // What a worker of yours, or another program, answers on the configured port.
  const set = {
    yours: 'none' as Probe, settingsError: '', built: true,
    portError: undefined as Error | undefined,
    // How many of the next starts end before their start line.
    failStarts: 0,
    // How long the look-up before the spawn takes, and then the start line.
    lookupMs: 0, listenMs: 0,
  };

  const createProcess = (): WorkerProcess => {
    let listen!: (value: { port: number; pid: number }) => void;
    let end!: (value: WorkerEnd) => void;
    const listening = new Promise<{ port: number; pid: number }>((done) => { listen = done; });
    const ended = new Promise<WorkerEnd>((done) => { end = done; });
    let spawn!: () => void;
    const spawned = new Promise<void>((done) => { spawn = done; });
    let own: Own | undefined;
    return {
      listening,
      ended,
      spawned,
      start: (given) => {
        const port = given || 50_000 + made.length;
        const started: Own = {
          port: given ?? -1, startedAt: clock.now(), alive: true, answer: 'usable', hold: false, stops: [],
          exit: (code, lastError, more) => {
            started.alive = false;
            end({ code, ...(lastError ? { lastError } : {}), ...more });
          },
        };
        own = started;
        made.push(started);
        const pid = 9_000 + made.length;
        const run = () => {
          spawn();
          if (set.failStarts > 0) {
            set.failStarts -= 1;
            started.exit(1, 'sample: cannot go on', { error: 'sample: cannot go on' });
          } else if (set.listenMs) clock.after(set.listenMs, () => listen({ port, pid }));
          else listen({ port, pid });
        };
        if (set.lookupMs) clock.after(set.lookupMs, run);
        else run();
      },
      stop: async () => {
        if (!own?.alive) return;
        own.stops.push(clock.now());
        if (!own.hold) own.exit(0);
        await ended;
      },
    };
  };

  const probe = (port: number, limit = 2_000): Promise<Probe> => {
    asked.push({ port, limit });
    const index = made.findIndex((w, i) => w.alive && (w.port || 50_000 + i) === port);
    const answer = index >= 0 ? made[index]!.answer : port === PORT ? set.yours : 'none';
    if (answer !== 'silent') return Promise.resolve(answer);
    return new Promise((resolve) => clock.after(limit, () => resolve(answer)));
  };

  const keeper = createWorkerKeeper({
    port: async () => {
      if (set.portError) throw set.portError;
      if (set.settingsError) throw new Error(set.settingsError);
      return PORT;
    },
    built: () => set.built,
    probe,
    createProcess,
    ...(options.mayStart === undefined ? {} : { mayStart: options.mayStart }),
    clock,
    sleep: sleepSignals().signals,
    changed: (state) => states.push(state),
    record: (event, facts, error) => { records.push({ event, facts, error }); },
  });
  const last = () => states.at(-1);
  const reason = () => { const s = last(); return s && s.state !== 'ready' ? s.reason : undefined; };
  const ready = () => last()?.state === 'ready';
  return { clock, made, asked, states, records, set, keeper, last, reason, ready };
}

// The app started its own worker and is connected to it.
async function connected() {
  const w = world();
  w.keeper.start();
  await w.clock.runUntil(() => w.made.length === 1 && w.ready(), 60_000);
  expect(w.made, 'the worker was started').toHaveLength(1);
  expect(w.last()).toEqual({ state: 'ready', address: at(PORT) });
  return w;
}

// Ends the running worker and waits for the next one; gives how long that took and what was said meanwhile.
async function crash(w: ReturnType<typeof world>) {
  const count = w.made.length;
  const crashed = w.clock.now();
  w.made[count - 1]!.exit(1, 'sample: cannot go on', { error: 'sample: cannot go on' });
  await w.clock.advance(500);
  const said = w.last();
  expect(await w.clock.runUntil(() => w.made.length > count, 120_000), `start ${count + 1}`).toBe(true);
  const wait = w.made[count]!.startedAt - crashed;
  expect(await w.clock.runUntil(w.ready, 10_000), `start ${count + 1} connects`).toBe(true);
  return { wait, said };
}

const stopped = (reason: 'crashed' | 'keeps-stopping') => ({ state: 'reconnecting', reason, error: 'sample: cannot go on' });

test('closing while it waits for a next try starts nothing more (AC2)', async () => {
  const w = await connected();
  w.made[0]!.exit(1, 'sample: cannot go on', { error: 'sample: cannot go on' });
  await w.clock.advance(500);
  expect(w.last(), 'it waits for the next try').toEqual(stopped('crashed'));
  let closed = false;
  void w.keeper.stop().then(() => { closed = true; });
  await w.clock.advance(600_000);
  expect(closed, 'closing ends').toBe(true);
  expect(w.made).toHaveLength(1);
});

test('a broken settings file is said, and read again (AC4)', async () => {
  const w = world();
  w.set.settingsError = "cannot read the worker's port from /home/sample/.harness/settings.json: not JSON";
  w.keeper.start();
  await w.clock.advance(500);
  expect(w.last()).toEqual({
    state: 'starting', reason: 'settings',
    error: "cannot read the worker's port from /home/sample/.harness/settings.json: not JSON",
  });
  expect(w.made, 'nothing is started on a guessed port').toEqual([]);
  await w.clock.advance(300_000);
  expect(w.made).toEqual([]);

  w.set.settingsError = '';
  expect(await w.clock.runUntil(w.ready, 120_000), 'it connects once the file is corrected').toBe(true);
  expect(w.made.map((own) => own.port)).toEqual([PORT]);
});

test('a silent port is asked three times, then a free port is used (AC9)', async () => {
  const w = world();
  w.set.yours = 'silent';
  w.keeper.start();
  expect(await w.clock.runUntil(() => w.made.length === 1, 60_000), 'the worker was started').toBe(true);
  expect(w.asked.filter((a) => a.port === PORT)).toEqual([
    { port: PORT, limit: 2_000 }, { port: PORT, limit: 2_000 }, { port: PORT, limit: 2_000 },
  ]);
  expect(w.made[0]!.port, 'on a free port').toBe(0);
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
  expect(w.last()).toEqual({ state: 'ready', address: at(50_000) });
  expect(w.states.filter((s) => s.state !== 'ready' && s.reason !== undefined), 'nothing about the port').toEqual([]);
});

test('three quick tries, then longer waits, and it never gives up (AC11)', async () => {
  const w = await connected();
  const waits: number[] = [];
  // Each worker crashes right after its first answer.
  for (let number = 1; number <= 100; number += 1) {
    const { wait, said } = await crash(w);
    waits.push(wait);
    expect(said, `after crash ${number}`).toEqual(stopped(number < 4 ? 'crashed' : 'keeps-stopping'));
  }
  console.log(`start times (ms): ${w.made.map((own) => own.startedAt).join(' ')}`);
  expect(waits).toEqual([1_000, 5_000, 15_000, 30_000, ...Array<number>(96).fill(60_000)]);
  expect(w.made).toHaveLength(101);
});

test('a worker that lived for a minute starts the count again (AC11)', async () => {
  const w = await connected();
  expect((await crash(w)).wait).toBe(1_000);
  expect((await crash(w)).wait).toBe(5_000);
  // Half a minute is not enough.
  await w.clock.advance(30_000);
  expect((await crash(w)).wait).toBe(15_000);
  await w.clock.advance(61_000);
  const again = await crash(w);
  expect(again.wait).toBe(1_000);
  expect(again.said).toEqual(stopped('crashed'));
  console.log(`start times (ms): ${w.made.map((own) => own.startedAt).join(' ')}`);
});

test('a frozen worker has ended before a new one starts (AC12)', async () => {
  const w = await connected();
  const old = w.made[0]!;
  old.hold = true;
  old.answer = 'silent';
  const silentFrom = w.clock.now();
  expect(await w.clock.runUntil(() => old.stops.length > 0, 60_000), 'the app gives it up').toBe(true);
  expect(old.alive, 'it was still alive then').toBe(true);
  expect(old.stops[0]! - silentFrom, 'within about half a minute').toBeLessThanOrEqual(35_000);

  await w.clock.advance(120_000);
  expect(w.made, 'none beside it while it lives').toHaveLength(1);
  expect(w.last()).toMatchObject({ state: 'reconnecting', reason: 'frozen' });

  const ended = w.clock.now();
  old.exit(1);
  expect(await w.clock.runUntil(() => w.made.length === 2, 120_000), 'a new one starts').toBe(true);
  expect(w.made[1]!.startedAt).toBeGreaterThanOrEqual(ended);
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
});

// The app found a worker of yours and is connected to it.
async function found() {
  const w = world();
  w.set.yours = 'usable';
  w.keeper.start();
  await w.clock.runUntil(w.ready, 60_000);
  expect(w.last(), 'your worker is used').toEqual({ state: 'ready', address: at(PORT) });
  expect(w.made).toEqual([]);
  return w;
}

test('a worker of yours that came back is used (AC13)', async () => {
  const w = await found();
  w.set.yours = 'none';
  expect(await w.clock.runUntil(() => w.reason() === 'gone', 30_000), 'it is seen to be gone').toBe(true);
  expect(w.last()).toMatchObject({ state: 'reconnecting' });
  // It is back before the app asks again, 2 s later.
  w.set.yours = 'usable';
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
  await w.clock.advance(120_000);
  expect(w.last()).toEqual({ state: 'ready', address: at(PORT) });
  expect(w.made, 'none of its own').toEqual([]);
});

test('a worker of yours that freezes is not stopped, and none is started beside it (AC13)', async () => {
  const w = await found();
  w.set.yours = 'silent';
  expect(await w.clock.runUntil(() => w.reason() === 'not-answering', 60_000), 'the freeze is noticed').toBe(true);
  expect(w.last()).toMatchObject({ state: 'reconnecting' });
  await w.clock.advance(600_000);
  expect(w.made, 'none beside it').toEqual([]);
  expect(w.reason()).toBe('not-answering');

  w.set.yours = 'usable';
  expect(await w.clock.runUntil(w.ready, 30_000), 'used again when it answers').toBe(true);
  expect(w.made).toEqual([]);

  w.set.yours = 'silent';
  expect(await w.clock.runUntil(() => w.reason() === 'not-answering', 60_000)).toBe(true);
  w.set.yours = 'none';
  expect(await w.clock.runUntil(() => w.made.length === 1, 30_000), 'its own, once yours is gone').toBe(true);
  expect(w.made[0]!.port).toBe(PORT);
});

test('a worker of yours that goes quiet after one refused check gets no second worker beside it (AC13)', async () => {
  const w = await found();
  w.set.yours = 'none';
  expect(await w.clock.runUntil(() => w.reason() === 'gone', 30_000), 'one check is refused').toBe(true);
  w.set.yours = 'silent';
  await w.clock.advance(600_000);
  expect(w.made, 'none beside it').toEqual([]);
  expect(w.reason()).toBe('not-answering');
});

test('what keeps the worker from being started does not count as its failure (AC11)', async () => {
  const kinds = {
    'settings': (w: ReturnType<typeof world>) => { w.set.settingsError = 'sample: not JSON'; },
    'not-built': (w: ReturnType<typeof world>) => { w.set.built = false; },
  };
  for (const [kind, fail] of Object.entries(kinds)) {
    const w = world();
    fail(w);
    w.keeper.start();
    await w.clock.advance(100_000);
    expect(w.reason(), `${kind}: it has been failing`).toBe(kind);
    w.set.settingsError = '';
    w.set.built = true;
    expect(await w.clock.runUntil(w.ready, 200_000), `${kind}: it connects`).toBe(true);
    const { wait, said } = await crash(w);
    expect(said, `${kind}: the first real crash`).toEqual(stopped('crashed'));
    expect(wait, `${kind}: and its wait`).toBe(1_000);
    void w.keeper.stop();
  }
});

test('the 10 s to start are counted from the spawn, not from the PATH look-up (AC8)', async () => {
  const w = world();
  w.set.lookupMs = 5_000;
  w.set.listenMs = 8_000;
  w.keeper.start();
  expect(await w.clock.runUntil(w.ready, 20_000), 'it connects').toBe(true);
  expect(w.made).toHaveLength(1);
  expect(w.made[0]!.stops, 'it was not given up').toEqual([]);

  // And the limit still holds after the spawn.
  const slow = world();
  slow.set.lookupMs = 5_000;
  slow.set.listenMs = 11_000;
  slow.keeper.start();
  expect(await slow.clock.runUntil(() => slow.reason() === 'start-failed', 20_000)).toBe(true);
  expect(slow.made[0]!.stops).toEqual([15_000]);
});

test('an invalid HARNESS_WORKER_PORT is not said to be the settings file (AC4)', async () => {
  const w = world();
  w.set.portError = new PortVariableError('abc is not a worker port');
  w.keeper.start();
  await w.clock.advance(500);
  expect(w.last()).toEqual({ state: 'starting', reason: 'port-variable', error: 'abc is not a worker port' });
  expect(w.made).toEqual([]);
});

test('told to start no worker, it starts none, with none there or after one has gone (AC3)', async () => {
  const none = world({ mayStart: false });
  none.keeper.start();
  await none.clock.advance(300_000);
  expect(none.asked.length, 'it does ask').toBeGreaterThan(1);
  expect(none.made).toEqual([]);
  expect(none.reason()).toBe('no-worker');

  const gone = world({ mayStart: false });
  gone.set.yours = 'usable';
  gone.keeper.start();
  expect(await gone.clock.runUntil(gone.ready, 60_000)).toBe(true);
  gone.set.yours = 'none';
  await gone.clock.advance(300_000);
  expect(gone.made).toEqual([]);
  expect(gone.reason()).toBe('no-worker');
  expect(gone.states.filter((s) => s.state !== 'ready' && s.reason === 'gone'), 'never "Starting one"').toEqual([]);
});

test('crashes and failed starts share one count, so taking turns still reaches the long waits (AC11)', async () => {
  const w = await connected();
  const waits: number[] = [];
  const said: (KeeperState | undefined)[] = [];
  // Three times in turn: the running worker crashes, and the start that follows fails.
  for (let turn = 0; turn < 3; turn += 1) {
    const count = w.made.length;
    const crashed = w.clock.now();
    w.set.failStarts = 1;
    w.made[count - 1]!.exit(1, 'sample: cannot go on', { error: 'sample: cannot go on' });
    await w.clock.advance(500);
    said.push(w.last());
    expect(await w.clock.runUntil(() => w.made.length === count + 1, 120_000), 'the start that fails').toBe(true);
    await w.clock.advance(500);
    said.push(w.last());
    expect(await w.clock.runUntil(() => w.made.length === count + 2, 120_000), 'the start that works').toBe(true);
    expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
    const failedAt = w.made[count]!.startedAt;
    waits.push(failedAt - crashed, w.made[count + 1]!.startedAt - failedAt);
  }
  expect(waits).toEqual([1_000, 5_000, 15_000, 30_000, 60_000, 60_000]);
  const startFailed = { state: 'reconnecting', reason: 'start-failed', error: 'sample: cannot go on' };
  expect(said).toEqual([
    stopped('crashed'), startFailed, stopped('crashed'), startFailed, stopped('keeps-stopping'), startFailed,
  ]);
});

const FULL_ERROR = 'Error: the disk is full\n    at listen (main.js:12:11)\nCaused by: Error: the volume is gone';

const events = (w: ReturnType<typeof world>) => w.records.map((r) => r.event);
const lastOf = (w: ReturnType<typeof world>, event: string) => w.records.filter((r) => r.event === event).at(-1);
// A record's facts as one text, so no name of a fact is prescribed.
const factsOf = (w: ReturnType<typeof world>, event: string) => Object.entries(lastOf(w, event)?.facts ?? {})
  .map(([name, value]) => `${name}=${value}`).join(' ');

test('every start, stop, crash, freeze and restart is handed to the log (AC1)', async () => {
  const w = await connected();
  expect(events(w)).toEqual(['worker-started']);
  for (const fact of [at(PORT), '9001', `${PORT}`]) expect(factsOf(w, 'worker-started')).toContain(fact);

  await w.clock.advance(30_000);
  w.made[0]!.exit(1, 'Error: the disk is full', { error: FULL_ERROR });
  expect(await w.clock.runUntil(() => w.made.length === 2, 60_000)).toBe(true);
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
  expect(events(w)).toEqual(['worker-started', 'worker-crashed', 'worker-restarting', 'worker-started']);
  expect(lastOf(w, 'worker-crashed')!.error, 'the full error').toBe(FULL_ERROR);
  expect(factsOf(w, 'worker-crashed'), 'the exit code').toMatch(/=1\b/);
  expect(factsOf(w, 'worker-crashed'), 'how long it lived').toMatch(/=30(000)?(\b|ms|s\b)/);
  expect(factsOf(w, 'worker-restarting'), 'the number of the try').toMatch(/=1\b/);
  expect(factsOf(w, 'worker-restarting'), 'the wait').toMatch(/=(1000\b|1000 ?ms|1 ?s\b)/);

  w.made[1]!.exit(null, undefined, { signal: 'SIGKILL' });
  expect(await w.clock.runUntil(() => w.made.length === 3, 60_000)).toBe(true);
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
  expect(factsOf(w, 'worker-crashed'), 'the signal').toContain('SIGKILL');

  const before = w.records.length;
  w.made[2]!.answer = 'silent';
  expect(await w.clock.runUntil(() => w.made.length === 4, 120_000), 'a new one takes over').toBe(true);
  expect(await w.clock.runUntil(w.ready, 10_000)).toBe(true);
  const since = events(w).slice(before);
  expect(since).toContain('worker-frozen');
  expect(since).toContain('worker-restarting');
  expect(since.at(-1)).toBe('worker-started');
  const silentFor = Object.entries(lastOf(w, 'worker-frozen')!.facts)
    .filter(([name]) => !/pid|process|port|address/i.test(name)).map(([, value]) => Number.parseFloat(`${value}`));
  expect(silentFor.some((n) => (n >= 5 && n <= 60) || (n >= 5_000 && n <= 60_000)), `how long it was silent: ${silentFor}`)
    .toBe(true);

  await w.keeper.stop();
  expect(events(w).at(-1)).toBe('worker-stopped');
  expect(factsOf(w, 'worker-stopped')).toContain('by itself');
});

test('a stop by force and a start that fails are handed to the log as such (AC1)', async () => {
  const w = await connected();
  w.made[0]!.hold = true;
  const stopping = w.keeper.stop();
  await w.clock.advance(15_000);
  w.made[0]!.exit(1, undefined, { forced: true });
  await stopping;
  expect(events(w).at(-1)).toBe('worker-stopped');
  expect(factsOf(w, 'worker-stopped')).toContain('by force');

  const failing = world();
  failing.set.failStarts = 1;
  failing.keeper.start();
  expect(await failing.clock.runUntil(() => failing.made.length === 2, 60_000)).toBe(true);
  expect(events(failing).slice(0, 2)).toEqual(['worker-crashed', 'worker-restarting']);
  expect(factsOf(failing, 'worker-crashed'), 'the exit code').toMatch(/=1\b/);
  void failing.keeper.stop();
});

test('a worker of yours that is found, goes away or cannot be used is handed to the log (AC1)', async () => {
  const w = await found();
  expect(events(w)).toEqual(['worker-found']);
  expect(factsOf(w, 'worker-found')).toContain(at(PORT));

  w.set.yours = 'none';
  expect(await w.clock.runUntil(() => w.reason() === 'gone', 30_000)).toBe(true);
  expect(events(w)).toContain('worker-gone');
  expect(factsOf(w, 'worker-gone')).toContain(at(PORT));

  for (const [answer, reason] of [['too-old', 'too-old'], ['silent', 'not-answering']] as const) {
    const blocked = world();
    blocked.set.yours = answer === 'silent' ? 'usable' : answer;
    blocked.keeper.start();
    if (answer === 'silent') {
      expect(await blocked.clock.runUntil(blocked.ready, 60_000)).toBe(true);
      blocked.set.yours = 'silent';
    }
    expect(await blocked.clock.runUntil(() => blocked.reason() === reason, 60_000), reason).toBe(true);
    expect(events(blocked), reason).toContain('worker-blocked');
    expect(factsOf(blocked, 'worker-blocked'), reason).toContain(at(PORT));
    expect(factsOf(blocked, 'worker-blocked'), reason).toMatch(reason === 'too-old' ? /old/ : /answer|frozen/);
    void blocked.keeper.stop();
  }
});

test('a reason that comes back after another has its line again (AC1)', async () => {
  const others = {
    'not-built': { from: (w: ReturnType<typeof world>) => { w.set.yours = 'none'; w.set.built = false; }, to: () => {} },
    'settings': {
      from: (w: ReturnType<typeof world>) => { w.set.settingsError = 'sample: not JSON'; },
      to: (w: ReturnType<typeof world>) => { w.set.settingsError = ''; },
    },
  };
  const cases = [['too-old', 'not-built'], ['too-old', 'settings'], ['not-answering', 'settings']] as const;
  for (const [reason, other] of cases) {
    const what = `${reason}, ${other}, ${reason}`;
    const w = world();
    w.set.yours = reason === 'too-old' ? 'too-old' : 'usable';
    w.keeper.start();
    if (reason === 'not-answering') {
      expect(await w.clock.runUntil(w.ready, 60_000), what).toBe(true);
      // Gone and then quiet: it is back to looking at the port round by round, settings and all.
      w.set.yours = 'none';
      expect(await w.clock.runUntil(() => w.reason() === 'gone', 30_000), what).toBe(true);
      w.set.yours = 'silent';
    }
    const lines = () => w.records.filter((r) => r.event === 'worker-blocked' && r.facts['reason'] === reason);
    expect(await w.clock.runUntil(() => w.reason() === reason, 60_000), what).toBe(true);
    await w.clock.advance(120_000);
    expect(lines(), `${what}: one line for all its looks`).toHaveLength(1);
    others[other].from(w);
    expect(await w.clock.runUntil(() => w.reason() === other, 120_000), what).toBe(true);
    others[other].to(w);
    w.set.yours = reason === 'too-old' ? 'too-old' : 'silent';
    expect(await w.clock.runUntil(() => w.reason() === reason, 120_000), what).toBe(true);
    await w.clock.advance(120_000);
    expect(lines(), `${what}: a line again`).toHaveLength(2);
    void w.keeper.stop();
  }
});

test('every reason that names the log has its line there, once, with the error shown (AC5)', async () => {
  const cases: [string, (w: ReturnType<typeof world>) => void, string | undefined][] = [
    ['settings', (w) => { w.set.settingsError = 'sample: not JSON'; }, 'sample: not JSON'],
    ['port-variable', (w) => { w.set.portError = new PortVariableError('abc is not a port'); }, 'abc is not a port'],
    ['not-built', (w) => { w.set.built = false; }, undefined],
    ['no-worker', () => {}, undefined],
  ];
  for (const [reason, fail, error] of cases) {
    const w = world(reason === 'no-worker' ? { mayStart: false } : {});
    fail(w);
    w.keeper.start();
    await w.clock.advance(300_000);
    expect(w.reason(), reason).toBe(reason);
    const said = w.records.filter((r) => Object.values(r.facts).includes(reason));
    expect(said, `${reason}: one line for all its tries`).toHaveLength(1);
    expect(said[0]!.error, `${reason}: the error text`).toBe(error);
    void w.keeper.stop();
  }
});

test('a start that fails and a worker that keeps stopping are logged with the reason and last line (AC5)', async () => {
  const failing = world();
  failing.set.failStarts = 1;
  failing.keeper.start();
  expect(await failing.clock.runUntil(() => failing.made.length === 2, 60_000)).toBe(true);
  // The stand-in's start that fails prints only this line, as a worker whose port is taken does.
  expect(factsOf(failing, 'worker-crashed')).toContain('start-failed');
  expect(lastOf(failing, 'worker-crashed')!.error).toBe('sample: cannot go on');
  void failing.keeper.stop();

  const w = await connected();
  for (let number = 1; number <= 4; number += 1) await crash(w);
  expect(factsOf(w, 'worker-crashed')).toContain('keeps-stopping');
  expect(lastOf(w, 'worker-crashed')!.error).toBe('sample: cannot go on');
});

test('AC4 a program that cannot prove itself: no worker beside it, one line, and it goes on when it is gone', async () => {
  const w = world();
  w.set.yours = 'not-proven';
  w.keeper.start();
  await w.clock.advance(20_000);
  expect(w.made, 'no worker is started beside it').toEqual([]);
  expect(w.last()).toEqual({ state: 'starting', reason: 'not-proven' });
  expect(w.asked.length, 'it is asked again every 2 s').toBeGreaterThanOrEqual(10);
  expect(w.asked.every((asked) => asked.port === PORT)).toBe(true);
  expect(w.records.filter((r) => r.event === 'worker-blocked').map((r) => r.facts))
    .toEqual([{ address: at(PORT), reason: 'not-proven' }]);

  w.set.yours = 'none';
  expect(await w.clock.runUntil(w.ready, 10_000), 'its own worker once the program is gone').toBe(true);
  expect(w.made.map((own) => own.port)).toEqual([PORT]);
  void w.keeper.stop();
});

for (const answer of ['not-proven', 'too-old'] as const) {
  test(`AC4 a worker it found whose place is taken (${answer}): said at once, never as gone, and none is started`, async () => {
    const w = await found();
    w.set.yours = answer;
    await w.clock.advance(30_000);
    expect(w.states, 'every state published').toEqual([
      { state: 'ready', address: at(PORT) },
      { state: 'reconnecting', reason: answer },
    ]);
    expect(w.records.map((r) => [r.event, r.facts]), 'every event logged').toEqual([
      ['worker-found', { address: at(PORT) }],
      ['worker-blocked', { address: at(PORT), reason: answer }],
    ]);
    expect(w.made).toEqual([]);
    void w.keeper.stop();
  });
}

test('AC6 its own worker ended and a stranger holds the port: it says stopped, then what it really does next', async () => {
  const w = await connected();
  w.set.yours = 'not-proven';
  w.made[0]!.exit(1, 'sample: cannot go on', { error: 'sample: cannot go on' });
  await w.clock.advance(30_000);
  expect(w.states, 'every state published').toEqual([
    { state: 'ready', address: at(PORT) },
    stopped('crashed'),
    { state: 'reconnecting', reason: 'not-proven' },
  ]);
  expect(events(w), 'every event logged').toEqual(['worker-started', 'worker-crashed', 'worker-restarting', 'worker-blocked']);
  expect(w.made, 'no second worker').toHaveLength(1);
  void w.keeper.stop();
});

// A clock for a test that asks a real server: a timer runs only when the test runs it.
function handClock() {
  let time = 0;
  let timers: readonly { readonly at: number; readonly ms: number; readonly run: () => void }[] = [];
  return {
    now: () => time,
    after: (ms: number, run: () => void) => {
      const timer = { at: time + ms, ms, run };
      timers = [...timers, timer];
      return () => { timers = timers.filter((other) => other !== timer); };
    },
    waiting: (ms: number) => timers.some((timer) => timer.ms === ms),
    run: (ms: number) => {
      const timer = timers.find((other) => other.ms === ms)!;
      timers = timers.filter((other) => other !== timer);
      time = timer.at;
      timer.run();
    },
  };
}

const unusedPort = () => new Promise<number>((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as AddressInfo;
    server.close(() => resolve(port));
  });
});

for (const [what, change] of [
  ['written again', (file: string) => fs.writeFileSync(file, 'd4'.repeat(32))],
  ['deleted', (file: string) => fs.rmSync(file)],
] as const) {
  test(`AC10 a changed key file does not end the app's own worker (${what})`, async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-key-'));
    const file = path.join(home, 'token');
    fs.writeFileSync(file, KEY);
    const port = await unusedPort();
    const session = newSession();
    let answered = 0;
    // The app's own worker: it read its key at its start, and holds that one however the file changes.
    const server = http.createServer((req, res) => {
      answered += 1;
      res.writeHead(pathOf(req.url) === '/api/health' ? 200 : 404,
        { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness' })
        .end(healthBody(req, KEY, session));
    });
    const clock = handClock();
    const proof = createWorkerProof(() => readKey(file));
    const states: KeeperState[] = [];
    let starts = 0;
    let stops = 0;
    const createProcess = (): WorkerProcess => {
      let listen!: (value: { port: number; pid: number }) => void;
      const listening = new Promise<{ port: number; pid: number }>((done) => { listen = done; });
      let end!: (value: WorkerEnd) => void;
      const ended = new Promise<WorkerEnd>((done) => { end = done; });
      return {
        listening,
        ended,
        spawned: Promise.resolve(),
        start: () => {
          starts += 1;
          server.listen(port, '127.0.0.1', () => listen({ port, pid: 9_001 }));
        },
        stop: async () => {
          stops += 1;
          server.closeAllConnections();
          server.close();
          end({ code: 0 });
          await ended;
        },
      };
    };
    const keeper = createWorkerKeeper({
      port: async () => port, built: () => true, probe: proof.probe, createProcess, clock,
      sleep: sleepSignals().signals, changed: (state) => states.push(state),
    });
    try {
      keeper.start();
      await expect.poll(() => states.at(-1), { timeout: 10_000 }).toEqual({ state: 'ready', address: at(port) });
      change(file);
      const before = answered;
      for (let check = 1; check <= 4; check += 1) {
        await expect.poll(() => clock.waiting(5_000), { message: `health check ${check} is due` }).toBe(true);
        clock.run(5_000);
        await expect.poll(() => answered, { message: `health check ${check} was made` }).toBe(before + check);
      }
      await expect.poll(() => clock.waiting(5_000), { message: 'the last check was judged' }).toBe(true);
      expect(states, 'it stayed connected').toEqual([{ state: 'ready', address: at(port) }]);
      expect([starts, stops], 'the same process: one start and no stop').toEqual([1, 0]);
    } finally {
      await keeper.stop();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}
