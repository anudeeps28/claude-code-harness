// The shape of GET /api/activity (worker/README.md's Interface).
import { listOf, object, texts } from './shape.js';

export type ActivityKind = 'done' | 'live' | 'ask' | 'stuck' | 'pr';

export interface ActivityEvent {
  readonly ts: string;
  readonly project: string;
  readonly fid: string;
  readonly kind: ActivityKind;
  // A plain sentence, in the worker's words.
  readonly text: string;
}

export interface Activity {
  // Newest first.
  readonly events: readonly ActivityEvent[];
}

// The answer as the activity list, or nothing when it is not one this app understands.
export function asActivity(data: unknown): Activity | undefined {
  const listed = listOf(object(data)['events'], (event) => texts(event, 'ts', 'project', 'fid', 'kind', 'text'));
  return listed ? data as Activity : undefined;
}
