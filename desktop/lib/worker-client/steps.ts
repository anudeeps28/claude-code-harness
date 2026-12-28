// The saved steps of a Feature, GET /api/features/<project>/<fid>/steps and `event: step` of its stream
// (worker/README.md's Interface), as far as the app reads them. A record is kept as it was sent.
import { listOf, numbers, object, texts } from './shape.js';

export interface StepRecord {
  readonly n: number;
  readonly ts: string;
  readonly run: string;
  readonly agent: string;
  readonly agentId: string | null;
  readonly story: string | null;
  readonly kind: string;
  readonly tool: string | null;
  readonly input: unknown;
  readonly result: unknown;
  readonly trimmed: boolean;
  readonly isError: boolean;
  readonly files: readonly string[];
  readonly thinking: string | null;
}

export interface StepPage {
  readonly steps: readonly StepRecord[];
  readonly next: number | null;
}

export const asStep = (data: unknown): StepRecord | undefined =>
  (numbers(data, 'n') && texts(data, 'ts', 'agent', 'kind') ? data as StepRecord : undefined);

export function asStepPage(data: unknown): StepPage | undefined {
  const { steps, next } = object(data);
  const whole = listOf(steps, (step) => asStep(step) !== undefined) && (next === null || typeof next === 'number');
  return whole ? data as StepPage : undefined;
}

// The most the worker gives at once.
const PAGE = 1000;

export const stepsPath = (project: string, fid: string, after: number): string =>
  `/api/features/${encodeURIComponent(project)}/${encodeURIComponent(fid)}/steps?after=${after}&limit=${PAGE}`;
