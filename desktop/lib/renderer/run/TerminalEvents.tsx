// A run with no saved step shows what its log tells, under the story dividers. A divider stands where its story
// started; a story whose start is not known has none.
import { Fragment } from 'react';
import type { FeatureDetail, FeatureStory } from '../../worker-client/index.js';
import { Divider, storyName } from './dividers.js';
import { clockOf } from './step-text.js';

type Events = NonNullable<FeatureDetail['activity']>;

// Before which event the story's divider stands; past the last for a story that started after all of them.
function placeOf({ started }: FeatureStory, events: Events): number | null {
  const at = Date.parse(started);
  if (Number.isNaN(at)) return null;
  const after = events.findIndex((event) => Date.parse(event.ts) >= at);
  return after < 0 ? events.length : after;
}

// Two equal lines of one second are told apart by their count, which events added later do not change.
function keysOf(events: Events): readonly string[] {
  const names = events.map((event) => `${event.ts} ${event.text}`);
  return names.map((name, at) => `${names.slice(0, at).filter((other) => other === name).length} ${name}`);
}

export function TerminalEvents({ events, stories }: { readonly events: Events; readonly stories: readonly FeatureStory[] }) {
  const places = stories.map((story) => ({ story, at: placeOf(story, events) }));
  const keys = keysOf(events);
  const dividers = (at: number) => places.filter((place) => place.at === at)
    .map(({ story }) => <Divider key={story.sid} name={storyName(stories, story.sid)} ts={story.started} />);
  return (
    <>
      {events.map((event, at) => (
        <Fragment key={keys[at]}>
          {dividers(at)}
          <p className="said said-event"><span className="num">{clockOf(event.ts)}</span> {event.text}</p>
        </Fragment>
      ))}
      {dividers(events.length)}
    </>
  );
}
