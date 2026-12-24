// A `need` event of the stream, as far as the app shows it.
import { object, texts } from './shape.js';

export interface NeedNews {
  readonly project: string;
  readonly fid: string;
  // The Feature's name and what it needs, both as the files have them.
  readonly title: string;
  readonly text: string;
}

export function asNeed(data: unknown): NeedNews | undefined {
  if (!texts(data, 'project', 'fid', 'title', 'text')) return undefined;
  const { project, fid, title, text } = object(data) as unknown as NeedNews;
  return { project, fid, title, text };
}
