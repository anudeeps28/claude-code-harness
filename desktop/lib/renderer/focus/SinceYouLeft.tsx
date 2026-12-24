// The newest events, in the worker's words and order, each with its local time (prototype lines 353-362).
import { type ActivityEvent, asActivity } from '../../worker-client/index.js';
import { Dot } from '../shared/Dot.js';
import { dotOf } from '../shared/dots.js';
import { useAsked } from '../shared/useAsked.js';
import { timeOf, useToday } from './time.js';

export interface SinceYouLeftProps {
  // The worker's address.
  readonly address: string | undefined;
  // The chosen project's id; null is all of them.
  readonly project: string | null;
  // Goes up with every event of the worker's stream: the list is then read again.
  readonly revision: number;
}

function Row({ event, today }: { readonly event: ActivityEvent; readonly today: Date }) {
  return (
    <li>
      <Dot {...dotOf(event.kind)} still />
      <span className="event-text">{event.text}</span>
      <time className="event-time num" dateTime={event.ts}>{timeOf(event.ts, today)}</time>
    </li>
  );
}

export function SinceYouLeft({ address, project, revision }: SinceYouLeftProps) {
  const query = project === null ? '' : `?project=${encodeURIComponent(project)}`;
  const { data, problem } = useAsked(address, `/api/activity${query}`, asActivity, 'an activity list', revision);
  const today = useToday();
  return (
    <section className="since" aria-label="Since you left">
      <h2>Since you left</h2>
      {problem !== undefined && (
        <p className="since-problem" role="status">What happened cannot be read. Trying again. {problem}</p>
      )}
      <ol>
        {data?.events.map((event, i) => <Row key={`${event.ts}/${event.project}/${event.fid}/${i}`} event={event} today={today} />)}
      </ol>
    </section>
  );
}
