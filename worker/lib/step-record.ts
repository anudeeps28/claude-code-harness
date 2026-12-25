// The step record of worker/README.md's Interface: one line of steps.jsonl, masked first and then cut at 8 KB.
import { maskText, maskValue } from './mask.js';

// What a record says about who did the step and when.
export interface StepOrigin {
  readonly ts: string;
  readonly run: string;
  readonly agent: string;
  readonly agentId: string | null;
  readonly story: string | null;
  readonly step: string | null;
}

export interface StepContent {
  readonly kind: 'tool' | 'message';
  readonly tool: string | null;
  readonly input: unknown;
  // null when the run ended before the tool answered.
  readonly result: unknown;
  readonly isError: boolean;
  readonly files: readonly string[];
  readonly thinking: string | null;
  readonly ms: number;
}

// A record that has no number yet: the file gives it one.
export type StepDraft = StepOrigin & StepContent & { readonly trimmed: boolean };

export type StepRecord = StepDraft & { readonly v: 1; readonly n: number };

const LIMIT = 8 * 1024;

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? 'null');

// The first `max` bytes of `text`, cut before a character that would be split.
function cutText(text: string, max: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return text;
  let end = Math.max(0, max);
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

// The longest start of `text` that takes at most `max` bytes as JSON.
function cutQuoted(text: string, max: number): string {
  const whole = cutText(text, max - 2);
  if (jsonBytes(whole) <= max) return whole;
  // Escapes make it longer than its bytes: the number of bytes that fits is found by halving.
  let low = 0;
  let high = Buffer.byteLength(whole);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(cutText(whole, mid)) <= max) low = mid;
    else high = mid - 1;
  }
  return cutText(whole, low);
}

// `value` with its shape kept, its strings cut and its last entries dropped so that it takes about `max` bytes.
function fit(value: unknown, max: number): unknown {
  if (typeof value === 'string') return cutQuoted(value, max);
  if (value === null || typeof value !== 'object') return value;
  const isList = Array.isArray(value);
  let left = max - 2;
  const kept: [string, unknown][] = [];
  for (const [name, held] of Object.entries(value)) {
    // The name, its colon and the comma.
    left -= isList ? 1 : jsonBytes(name) + 2;
    if (left <= 0) break;
    const fitted = fit(held, left);
    left -= jsonBytes(fitted);
    kept.push([name, fitted]);
  }
  return isList ? kept.map(([, held]) => held) : Object.fromEntries(kept);
}

interface Cut {
  readonly value: unknown;
  readonly trimmed: boolean;
}

function cutInput(input: unknown): Cut {
  if (input === null || jsonBytes(input) <= LIMIT) return { value: input, trimmed: false };
  return { value: fit(input, LIMIT), trimmed: true };
}

// Text is cut as text; anything else that is too long becomes its JSON text, cut.
function cutResult(result: unknown): Cut {
  if (typeof result !== 'string' && jsonBytes(result) <= LIMIT) return { value: result, trimmed: false };
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  const value = cutText(text, LIMIT);
  return { value, trimmed: value !== text };
}

export function draftOf(origin: StepOrigin, content: StepContent): StepDraft {
  const input = cutInput(maskValue(content.input ?? null));
  const result = cutResult(maskValue(content.result ?? null));
  return {
    ...origin,
    ...content,
    input: input.value,
    result: result.value,
    thinking: content.thinking === null ? null : maskText(content.thinking),
    files: content.files.map(maskText),
    trimmed: input.trimmed || result.trimmed,
  };
}
