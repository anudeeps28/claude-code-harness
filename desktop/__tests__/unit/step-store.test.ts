// Which saved step takes the place of a running call's line (story 6j2VRX4JVGrRFvMR).
import { expect, test } from 'vitest';
import { addSteps, afterNews, NO_STEPS } from '../../lib/renderer/run/step-store.js';
import type { StepRecord } from '../../lib/worker-client/index.js';
import { step } from './support/session-worker.js';

const record = (n: number, ts: string) => step(n, { ts, input: { command: 'npm test' } }) as unknown as StepRecord;
const running = afterNews(NO_STEPS, {
  kind: 'tool-call', callId: 'c1', agent: 'orchestrator', tool: 'Bash', input: { command: 'npm test' }, ts: '2026-12-28T11:00:00.000Z',
});

test('an older identical step does not take the line of the call running now (AC3)', () => {
  const after = addSteps(running, [record(1, '2026-12-28T10:00:00.000Z')]);
  expect(after.steps.map((s) => s.n), 'companion: the old step is held').toEqual([1]);
  expect(after.pending.map((call) => call.callId)).toEqual(['c1']);
});

test('the step saved after the line appeared takes its place (AC3)', () => {
  const after = addSteps(running, [record(1, '2026-12-28T10:00:00.000Z'), record(2, '2026-12-28T11:00:02.000Z')]);
  expect(after.pending).toEqual([]);
});
