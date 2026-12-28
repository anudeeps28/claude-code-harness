// The Plan tab: the plan's Markdown with its tables and its version, raw HTML as text, nothing loaded by a link or a
// picture, and a feature at its plan gate opens here (story 6j2VRX4JVGrRFvMR).
import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { card, tidy } from './support/board-worker.js';
import { runScreen } from './support/run-worker.js';
import { openSession, openTab, tab, until, words } from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

// A plan of the size this repo's own have: about 70 KB, thirty stories, each with its table.
const section = (n: number) => [
  `## Story #S${n} — Part ${n} of the usage work`, '',
  '| Fact | Where it is put | Used for |', '|---|---|---|',
  ...Array.from({ length: 8 }, (_, row) => `| Fact ${n}.${row + 1} | \`worker/lib/part-${n}.ts\` | criteria ${row + 1} |`), '',
  ...Array.from({ length: 20 }, (_, line) => `- Line ${line + 1} of story ${n}: the meter counts each call once, and the invoice shows it.`), '',
].join('\n');

const HOSTILE = [
  '<script>window.planRan=1</script>', '',
  'Inline <img src=https://example.invalid/a.png onerror=window.planRan=1> picture.', '',
  '![a picture](https://example.invalid/b.png)', '',
  '[a link](https://example.invalid/c) and https://example.invalid/d and [bad](javascript:window.planRan=1)', '',
].join('\n');

const PLAN = ['# The usage plan', '', HOSTILE, ...Array.from({ length: 30 }, (_, i) => section(i + 1))].join('\n');

const tables = () => Array.from(runScreen().querySelectorAll('table'));

test('tables render, HTML does not (AC6, AC7)', async () => {
  expect(PLAN.length, 'companion: the plan is of real size').toBeGreaterThan(60_000);
  await openSession({ detail: { plan: { version: 2, text: PLAN } } }, closers);
  await openTab('Plan');
  await until(() => expect(tables()).toHaveLength(30), 20_000);
  expect(words()).toContain('Plan v2');
  const [first] = tables();
  expect(Array.from(first!.querySelectorAll('th'), (th) => tidy(th.textContent))).toEqual(['Fact', 'Where it is put', 'Used for']);
  expect(within(runScreen()).getByRole('heading', { name: 'The usage plan' })).toBeDefined();
  expect(words()).toContain('Line 12 of story 30');

  expect(words()).toContain('<script>window.planRan=1</script>');
  expect(words()).toContain('<img src=https://example.invalid/a.png onerror=window.planRan=1>');
  expect(words()).toContain('a link');
  expect(runScreen().querySelectorAll('script, img, iframe, object, video, audio, source, link')).toHaveLength(0);
  const loading = Array.from(runScreen().querySelectorAll('a[href], [src]'), (e) => e.outerHTML);
  expect(loading, 'nothing that loads an address').toEqual([]);
});

const gated = card('shop', 'usage', 'Usage billing', {
  lane: 'upNext', dot: 'ask', status: 'Plan gate', line: 'Plan gate',
  need: { kind: 'planGate', text: 'The plan for Usage billing is ready for you.', body: '', answers: [], ids: ['n1'] },
});

test('a plan gate opens here (AC6)', async () => {
  const gate = { shown: true, approved: false, unanswered: [], needsRevision: false, canApprove: true };
  await openSession({
    card: gated, where: 'needsYou', detail: { gate, plan: { version: 1, text: `# The usage plan\n\n${section(1)}` } },
  }, closers);
  expect((await tab('Plan')).getAttribute('aria-selected')).toBe('true');
  expect((await tab('Session')).getAttribute('aria-selected')).toBe('false');
  await until(() => expect(tables()).toHaveLength(1));
  expect(words()).toContain('Plan v1');
});

test('a feature that is not at its plan gate opens on Session (AC6)', async () => {
  await openSession({ detail: { plan: { version: 1, text: `# The usage plan\n\n${section(1)}` } } }, closers);
  expect((await tab('Session')).getAttribute('aria-selected')).toBe('true');
  expect((await tab('Plan')).getAttribute('aria-selected')).toBe('false');
  expect(tables()).toHaveLength(0);
});

test('a plan that cannot be read is said in words, and the screen lives on (AC6)', async () => {
  const why = 'plan.md cannot be read: permission denied';
  await openSession({ detail: { plan: { version: 0, text: '' }, warnings: [why] } }, closers);
  await openTab('Plan');
  await until(() => expect(words()).toContain(why));
  await openTab('Session');
  expect((await tab('Session')).getAttribute('aria-selected')).toBe('true');
});
