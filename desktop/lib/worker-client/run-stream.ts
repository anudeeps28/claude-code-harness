// The stream of one Feature's run, GET /api/features/<project>/<fid>/stream: each saved step, and what the run does
// right now (worker/README.md's Interface).
import { checkAddress } from './address.js';
import { object, texts } from './shape.js';
import { asStep, type StepRecord } from './steps.js';
import { type EventStream, keepOpen, type StreamClock, type StreamEvent } from './stream.js';

interface From {
  readonly ts: string;
  readonly agent: string;
}

export type RunNews = From & (
  | { readonly kind: 'text'; readonly text: string; readonly partial: boolean }
  | { readonly kind: 'tool-call'; readonly callId: string; readonly tool: string; readonly input: unknown }
  | { readonly kind: 'tool-result'; readonly callId: string }
  | { readonly kind: 'started' | 'ended' }
);

export interface RunListener {
  // A connection was taken: what was saved while there was none has to be read.
  readonly onOpen: () => void;
  readonly onLost: () => void;
  readonly onStep: (step: StepRecord) => void;
  readonly onNews: (news: RunNews) => void;
}

// What the app reads of an `event: run`; nothing for a kind it does not show.
export function asRunNews(data: unknown): RunNews | undefined {
  if (!texts(data, 'ts', 'kind', 'agent')) return undefined;
  const { kind } = object(data);
  const news = data as RunNews;
  if (kind === 'text') return texts(data, 'text') ? news : undefined;
  if (kind === 'tool-call') return texts(data, 'callId', 'tool') ? news : undefined;
  if (kind === 'tool-result') return texts(data, 'callId') ? news : undefined;
  return kind === 'started' || kind === 'ended' ? news : undefined;
}

function tell(listener: RunListener, { name, data }: StreamEvent): void {
  if (name === 'step') {
    const step = asStep(data);
    if (step !== undefined) listener.onStep(step);
  }
  if (name !== 'run') return;
  const news = asRunNews(data);
  if (news !== undefined) listener.onNews(news);
}

export function openRunStream(
  address: string, project: string, fid: string, listener: RunListener, clock?: StreamClock,
): EventStream {
  const url = `${checkAddress(address)}/api/features/${encodeURIComponent(project)}/${encodeURIComponent(fid)}/stream`;
  const connection = () => ({ url, onOpen: listener.onOpen, onEvent: (event: StreamEvent) => tell(listener, event) });
  return keepOpen(connection, listener.onLost, clock);
}
