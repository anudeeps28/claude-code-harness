// The Session tab follows its run: no step missing or doubled between the paged load and the live stream, also after
// the stream drops, and a run with tens of thousands of steps stays quick to follow (story 6j2VRX4JVGrRFvMR).
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { facts } from './support/run-worker.js';
import { openSession, rowsWith, step, type StepData, tab, toolRows, until, type Worker } from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

// A call whose command names its number as no other text does.
const numbered = (n: number) => step(n, { input: { command: `run s${String(n).padStart(5, '0')}z` } });
const mark = (n: number) => `s${String(n).padStart(5, '0')}z`;
const range = (from: number, to: number): StepData[] => Array.from({ length: to - from + 1 }, (_, i) => numbered(from + i));

function expectEachOnce(from: number, to: number): void {
  const rows = toolRows().map((row) => row.querySelector('summary')?.textContent ?? '');
  const wrong = range(from, to).map((s) => s.n)
    .map((n) => [n, rows.filter((text) => text.includes(mark(n))).length] as const)
    .filter(([, times]) => times !== 1);
  expect(wrong, `steps ${from} to ${to} that do not stand exactly once, as [step, times]`).toEqual([]);
}

test('no step is missing or doubled between the paged load and the live stream (AC3, AC8)', async () => {
  const worker = await openSession({
    steps: range(1, 250),
    // Saved while the first page is on its way: one that the page holds already, and one that it does not.
    onFirstPage: (saving: Worker) => saving.save(numbered(251), true),
  }, closers);
  await tab('Session');
  await until(() => expect(rowsWith(mark(251))).toHaveLength(1), 6_000);
  expectEachOnce(190, 251);

  await until(() => expect(worker.listening()).toBeGreaterThan(0));
  worker.save(numbered(252), true);
  await until(() => expect(rowsWith(mark(252))).toHaveLength(1));
  expectEachOnce(190, 252);
});

test('after the stream drops and comes back, what was saved meanwhile is there, once each (AC3, AC8)', async () => {
  const worker = await openSession({ steps: range(1, 250) }, closers);
  await tab('Session');
  await until(() => expect(rowsWith(mark(250))).toHaveLength(1), 6_000);
  await until(() => expect(worker.listening()).toBeGreaterThan(0));

  worker.drop();
  worker.save(numbered(251), false);
  worker.save(numbered(252), false);
  // The app waits a second before it opens a lost stream again.
  await until(() => expect(worker.listening(), 'the stream is opened again').toBeGreaterThan(0), 8_000);
  worker.save(numbered(253), true);
  await until(() => expect(rowsWith(mark(253))).toHaveLength(1), 6_000);
  await until(() => expect(rowsWith(mark(252))).toHaveLength(1));
  expectEachOnce(190, 253);
});

test('20000 saved steps stay quick to follow: nothing is loaded again and few rows are drawn (AC3, AC8)', async () => {
  const worker = await openSession({ steps: range(1, 20_000) }, closers);
  await tab('Session');
  await until(() => expect(rowsWith(mark(20_000))).toHaveLength(1), 60_000);
  expect(toolRows().length, 'rows drawn').toBeLessThan(2_000);
  await until(() => expect(worker.listening()).toBeGreaterThan(0));
  const loaded = worker.stepsAsked.length;

  worker.save(numbered(20_001), true);
  await until(() => expect(rowsWith(mark(20_001))).toHaveLength(1), 10_000);
  const before = worker.detailAsked();
  worker.changed({ title: 'Usage billing, renamed', tests: { passed: 1, total: 1 } });
  await until(() => expect(worker.detailAsked(), 'the detail is asked again').toBeGreaterThan(before), 10_000);
  await until(() => expect(facts()['Tests'], 'the new detail is shown').toMatch(/1\D+1/), 10_000);
  // What follows a detail event has had time to be asked for once a later step has come through.
  worker.save(numbered(20_002), true);
  await until(() => expect(rowsWith(mark(20_002))).toHaveLength(1), 10_000);

  const since = worker.stepsAsked.slice(loaded).map((query) => Number(query.get('after') ?? 0));
  expect(since.length, `pages asked for after the load: after=${since.join(',')}`).toBeLessThanOrEqual(3);
  expect(since.filter((after) => after < 19_000), 'no page from the start again').toEqual([]);
  expect(toolRows().length, 'rows drawn').toBeLessThan(2_000);
  // 20,000 steps are loaded and drawn: the first wait alone may take 60 s on a CI runner.
}, 120_000);
