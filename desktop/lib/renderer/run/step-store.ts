// What the run screen holds of a run: the saved steps in their order, the calls running now and the sentence the
// orchestrator is saying. Each change gives a new value.
import type { RunNews, StepRecord } from '../../worker-client/index.js';

export const ORCHESTRATOR = 'orchestrator';

export interface PendingCall {
  readonly callId: string;
  readonly agent: string;
  readonly tool: string;
  readonly input: unknown;
  readonly ts: string;
}

export interface Typing {
  readonly text: string;
  // The whole sentence has arrived.
  readonly done: boolean;
}

export interface RunSteps {
  readonly steps: readonly StepRecord[];
  readonly pending: readonly PendingCall[];
  readonly typing: Typing | null;
  // Every saved step has been read once.
  readonly loaded: boolean;
  readonly problem?: string;
}

export const NO_STEPS: RunSteps = { steps: [], pending: [], typing: null, loaded: false };

// Both lists are in the order of their numbers; a number stands once.
function merge(held: readonly StepRecord[], added: readonly StepRecord[]): readonly StepRecord[] {
  const last = held[held.length - 1]?.n ?? 0;
  if ((added[0]?.n ?? Infinity) > last) return held.concat(added);
  const all: StepRecord[] = [];
  let at = 0;
  for (const step of added) {
    while (at < held.length && (held[at] as StepRecord).n < step.n) all.push(held[at++] as StepRecord);
    if (held[at]?.n !== step.n) all.push(step);
  }
  return all.concat(held.slice(at));
}

// The saved record of a call takes the place of its running line. A step is saved when its call is over, so one
// saved before the line appeared is an older, equal call.
function withoutSaved(pending: readonly PendingCall[], added: readonly StepRecord[]): readonly PendingCall[] {
  if (pending.length === 0) return pending;
  return added.reduce((left, step) => {
    const input = JSON.stringify(step.input);
    const saved = Date.parse(step.ts);
    const at = left.findIndex((c) => saved >= Date.parse(c.ts)
      && c.agent === step.agent && c.tool === step.tool && JSON.stringify(c.input) === input);
    return at < 0 ? left : left.filter((_, i) => i !== at);
  }, pending);
}

const said = (step: StepRecord): boolean => step.kind === 'message' && step.agent === ORCHESTRATOR;

export function addSteps(state: RunSteps, added: readonly StepRecord[]): RunSteps {
  const last = state.steps[state.steps.length - 1]?.n ?? 0;
  const steps = merge(state.steps, added);
  if (steps.length === state.steps.length) return state;
  // A newer message has been saved since the sentence was said: the sentence is among the saved ones.
  const told = state.typing?.done === true && added.some((step) => step.n > last && said(step));
  return { ...state, steps, pending: withoutSaved(state.pending, added), typing: told ? null : state.typing };
}

// What a lost stream or an ended run leaves unknown.
export const dropped = (state: RunSteps): RunSteps => ({ ...state, pending: [], typing: null });

function typed(typing: Typing | null, text: string, partial: boolean): Typing {
  if (!partial) return { text, done: true };
  return { text: (typing === null || typing.done ? '' : typing.text) + text, done: false };
}

export function afterNews(state: RunSteps, news: RunNews): RunSteps {
  if (news.kind === 'text') {
    return news.agent === ORCHESTRATOR ? { ...state, typing: typed(state.typing, news.text, news.partial) } : state;
  }
  if (news.kind === 'tool-call') {
    const { callId, agent, tool, input, ts } = news;
    return { ...state, pending: [...state.pending.filter((c) => c.callId !== callId), { callId, agent, tool, input, ts }] };
  }
  if (news.kind === 'tool-result') return { ...state, pending: state.pending.filter((c) => c.callId !== news.callId) };
  return dropped(state);
}

// The sentence to type under the steps; nothing once the newest saved message says the same.
export function typingShown({ steps, typing }: RunSteps): string {
  if (typing === null || typing.text === '') return '';
  for (let at = steps.length - 1; at >= 0; at -= 1) {
    const step = steps[at] as StepRecord;
    if (!said(step)) continue;
    const saved = String(step.result ?? '').trim();
    const text = typing.text.trim();
    return saved === text || (step.trimmed && text.startsWith(saved)) ? '' : typing.text;
  }
  return typing.text;
}
