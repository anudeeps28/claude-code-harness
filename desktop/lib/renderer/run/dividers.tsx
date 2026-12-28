// The line that says which story what follows belongs to (prototype line 594).
import type { FeatureStory } from '../../worker-client/index.js';
import { clockOf } from './step-text.js';

export function storyName(stories: readonly FeatureStory[], sid: string): string {
  const at = stories.findIndex((story) => story.sid === sid);
  if (at < 0) return `Story #${sid}`;
  const title = stories[at]?.title ?? '';
  return title === '' ? `Story ${at + 1}` : `Story ${at + 1} · ${title}`;
}

export function Divider({ name, ts }: { readonly name: string; readonly ts: string }) {
  const time = clockOf(ts);
  return <div className="story-divider num">{time === '' ? name : `${name} · ${time}`}</div>;
}
