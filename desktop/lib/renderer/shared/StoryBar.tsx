// One segment per story, in the plan's order; the colour is the worker's state, also told in words.
import type { BoardCard } from '../../worker-client/index.js';
import './story-bar.css';

export function StoryBar({ stories }: { readonly stories: BoardCard['stories'] }) {
  if (stories.length === 0) return null;
  const done = stories.filter((s) => s.bar === 'done').length;
  return (
    <span className="bar" role="img" aria-label={`${done} of ${stories.length} stories done`}>
      {stories.map((story) => <span key={story.sid} className="bar-seg" data-bar={story.bar} />)}
    </span>
  );
}
