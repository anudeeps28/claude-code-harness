// @vitest-environment node
// When a worker counts as frozen. The checks, the clock and the sleep signals are the test's own.
import { expect, test } from 'vitest';
import { type Health, watchHealth } from '../../lib/main/worker-health.js';
import type { Probe } from '../../lib/main/worker-probe.js';
import { FalseClock, sleepSignals } from './support/false-clock.js';

function watched() {
  const clock = new FalseClock();
  const sleep = sleepSignals();
  const reports: { readonly at: number; readonly health: Health }[] = [];
  const limits: number[] = [];
  // What the next checks get, then `always` for every one after them.
  const next: Probe[] = [];
  const state = { always: 'usable' as Probe, checks: 0, missed: 0 };
  const probe = (limitMs: number): Promise<Probe> => {
    limits.push(limitMs);
    state.checks += 1;
    const answer = next.shift() ?? state.always;
    if (answer !== 'silent') return Promise.resolve(answer);
    return new Promise((resolve) => clock.after(limitMs, () => { state.missed += 1; resolve(answer); }));
  };
  const stop = watchHealth({ probe, clock, sleep: sleep.signals, report: (health) => reports.push({ at: clock.now(), health }) });
  const froze = () => reports.filter((r) => r.health === 'frozen');
  const answeredSince = (at: number) => reports.some((r) => r.health === 'answers' && r.at >= at);
  return { clock, sleep, reports, limits, next, state, froze, answeredSince, stop };
}

test('three checks without an answer are a freeze, two are not (AC12)', async () => {
  const w = watched();
  await w.clock.advance(12_000);
  expect(w.answeredSince(0), 'a worker that answers is seen to').toBe(true);

  // Twice in turn: only checks in a row count.
  for (const round of [1, 2]) {
    w.next.push('silent', 'silent');
    expect(await w.clock.runUntil(() => w.state.missed === 2 * round, 60_000), 'two checks missed').toBe(true);
    const then = w.clock.now();
    await w.clock.advance(20_000);
    expect(w.answeredSince(then), 'it answers again').toBe(true);
    expect(w.froze(), 'two are not a freeze').toEqual([]);
  }

  const silentFrom = w.clock.now();
  w.state.always = 'silent';
  expect(await w.clock.runUntil(() => w.froze().length > 0, 120_000), 'a freeze is noticed').toBe(true);
  expect(w.state.missed - 4, 'at the third missed check').toBe(3);
  const took = w.froze()[0]!.at - silentFrom;
  console.log(`silent from ${silentFrom} ms, frozen ${took} ms later`);
  expect(took, 'each check waits 5 s').toBeGreaterThanOrEqual(15_000);
  expect(took, 'within about half a minute').toBeLessThanOrEqual(35_000);
  expect([...new Set(w.limits)]).toEqual([5_000]);
  w.stop();
});

test('waking from sleep is not a freeze (AC12)', async () => {
  // The short sleep is one the late timers cannot show: only the signals tell of it, and the check that was
  // under way answers after it.
  const cases = [
    { signalled: true, slept: 3_600_000 }, { signalled: false, slept: 3_600_000 }, { signalled: true, slept: 8_000 },
  ];
  for (const { signalled, slept } of cases) {
    const label = `${signalled ? "with Electron's sleep signals" : 'without them'}, ${slept} ms`;
    const w = watched();
    await w.clock.advance(12_000);
    expect(w.answeredSince(0), `${label}: it answers before`).toBe(true);

    // Two checks missed and a third under way when the computer goes to sleep.
    w.state.always = 'silent';
    expect(await w.clock.runUntil(() => w.state.missed === 2, 60_000), `${label}: two missed`).toBe(true);
    const checks = w.state.checks;
    expect(await w.clock.runUntil(() => w.state.checks > checks, 10_000), `${label}: a third under way`).toBe(true);
    expect(w.state.missed, `${label}: and not yet missed`).toBe(2);
    if (signalled) w.sleep.suspend();
    w.clock.sleep(slept);
    if (signalled) w.sleep.resume();
    const woke = w.clock.now();

    // Counting starts 10 s after waking, and three checks take 15 s more.
    await w.clock.advance(24_000);
    console.log(`${label}: woke at ${woke} ms, frozen at ${w.froze()[0]?.at ?? 'never'}`);
    expect(w.froze(), `${label}: no freeze`).toEqual([]);
    w.state.always = 'usable';
    await w.clock.advance(20_000);
    expect(w.answeredSince(woke), `${label}: it answers after`).toBe(true);
    expect(w.froze()).toEqual([]);

    // The checks still count after a sleep.
    w.state.always = 'silent';
    expect(await w.clock.runUntil(() => w.froze().length > 0, 120_000), `${label}: a later freeze is seen`).toBe(true);
    w.stop();
  }
});

test('a resume that never comes does not end the checks, and the sleep is still no freeze (AC12)', async () => {
  for (const slept of [0, 3_600_000]) {
    const w = watched();
    await w.clock.advance(12_000);
    w.sleep.suspend();
    w.state.always = 'silent';
    w.clock.sleep(slept);
    const woke = w.clock.now();
    await w.clock.advance(20_000);
    if (slept > 0) expect(w.froze(), 'no freeze right after waking').toEqual([]);
    expect(await w.clock.runUntil(() => w.froze().length > 0, 600_000), `slept ${slept}: checked again`).toBe(true);
    expect(w.froze()[0]!.at - woke, 'three checks and no fewer').toBeGreaterThanOrEqual(15_000);
    w.stop();
  }
});
