// Splits the text of an event stream into its events. A frame may be cut anywhere, also inside a line end.
import type { StreamEvent } from './stream.js';

const FRAME_END = /\r?\n\r?\n/;

// A comment (": ping") or a frame with no data is no event.
function eventOf(frame: string): StreamEvent | null {
  const lines = frame.split(/\r?\n/);
  const field = (name: string) => lines.filter((line) => line.startsWith(`${name}:`))
    .map((line) => line.slice(name.length + 1).replace(/^ /, ''));
  const [name] = field('event');
  const data = field('data');
  if (name === undefined || data.length === 0) return null;
  try {
    return { name, data: JSON.parse(data.join('\n')) as unknown };
  } catch (error) {
    console.warn(`The worker's "${name}" event is not JSON and was left out:`, error);
    return null;
  }
}

export interface Frames {
  readonly events: readonly StreamEvent[];
  // The start of a frame that has not ended yet.
  readonly rest: string;
}

export function readFrames(text: string): Frames {
  const frames = text.split(FRAME_END);
  const rest = frames.pop() ?? '';
  return { events: frames.flatMap((frame) => eventOf(frame) ?? []), rest };
}
