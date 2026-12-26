// Reads feature-state.md as /implement writes it (ARCHITECTURE.md section 4): `key: value` header lines, then
// `story <sid>: status=... title=... blockers=...` lines. Headings and blank lines are skipped; any other line is a warning.
import { scanPairs } from './kv.js';

export interface StoryState {
  readonly sid: string;
  readonly title: string;
  readonly status: string;
  readonly commit?: string;
  readonly started?: string;
  readonly finished?: string;
  readonly base?: string;
  // Every other key=value of the story line, unknown keys kept.
  readonly [key: string]: string | undefined;
}

export interface FeatureState {
  readonly header: Readonly<Record<string, string>>;
  readonly stories: readonly StoryState[];
  readonly warnings: readonly string[];
}

// The plan gate is shown and waits for its approval.
export const atGate = (header: FeatureState['header']): boolean =>
  header['gate-shown'] === 'yes' && header['plan-approved'] !== 'yes';

const STORY_LINE = /^story\s+(\S+?):\s*(.*)$/;
const HEADER_LINE = /^([A-Za-z][A-Za-z0-9_-]*):\s?(.*)$/;

function parseStory(sid: string, rest: string): StoryState | null {
  const pairs = scanPairs(rest, true);
  if (pairs === null) return null;
  const fields: Record<string, string> = { sid, title: '', status: '' };
  for (const [key, value] of pairs) fields[key] = value;
  return fields as unknown as StoryState;
}

export function readFeatureState(text: string): FeatureState {
  const header: Record<string, string> = {};
  const stories: StoryState[] = [];
  const warnings: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const story = STORY_LINE.exec(line);
    if (story !== null) {
      const parsed = parseStory(story[1] as string, story[2] as string);
      if (parsed === null) warnings.push(`feature-state: story line has no key=value pairs: ${line}`);
      else stories.push(parsed);
      continue;
    }
    const head = HEADER_LINE.exec(line);
    if (head !== null) {
      // The first occurrence of a key wins, as in phase.md.
      if (!Object.hasOwn(header, head[1] as string)) header[head[1] as string] = (head[2] as string).trim();
    }
    else warnings.push(`feature-state: line not understood: ${line}`);
  }
  return { header, stories, warnings };
}
