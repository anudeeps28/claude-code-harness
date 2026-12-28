// The stories that a Feature's plan.md names, by its `## Story #<sid>` headings; text inside a code fence is no heading.
import path from 'node:path';
import { checkedFolder, readFeatureText } from '../feature-file.js';

const PLAN_STORY = /^## +Story +#([A-Za-z0-9_.-]*[A-Za-z0-9_-])/;
const OPENING = /^\s*(`{3,}|~{3,})(.*)$/;
const CLOSING = /^\s*(`{3,}|~{3,})\s*$/;

export interface PlanStories {
  readonly ids: readonly string[];
  // Why a plan.md that is there could not be read: its stories are then not known.
  readonly unread?: string;
}

function fenceAt(line: string): string | null {
  const [, fence, rest = ''] = OPENING.exec(line) ?? [];
  return fence === undefined || (fence.startsWith('`') && rest.includes('`')) ? null : fence;
}

// A fence that is never closed is taken as plain text, so that no story goes missing behind it.
function outsideFences(lines: readonly string[]): readonly string[] {
  const outside: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const fence = fenceAt(lines[at] as string);
    const end = fence === null ? -1 : lines.findIndex((line, i) => i > at && CLOSING.exec(line)?.[1]?.startsWith(fence) === true);
    if (end < 0) outside.push(lines[at] as string);
    else at = end;
  }
  return outside;
}

// The lines of the Feature's plan.md; none when it cannot be read.
export function planLines(projectDir: string, fid: string): readonly string[] {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return [];
  const { text, warning } = readFeatureText(path.join(folder.dir, 'plan.md'), ['tasks', 'features', fid, 'plan.md'].join('/'));
  if (warning !== undefined) console.warn(warning);
  return (text ?? '').split(/\r?\n/);
}

// A project with no plan.md has no stories here and nothing unread.
export function planStories(projectDir: string, fid: string): PlanStories {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return { ids: [], ...(folder.warning === undefined ? {} : { unread: folder.warning }) };
  const { text, warning } = readFeatureText(path.join(folder.dir, 'plan.md'), ['tasks', 'features', fid, 'plan.md'].join('/'));
  const ids = outsideFences((text ?? '').split(/\r?\n/)).flatMap((line) => PLAN_STORY.exec(line)?.slice(1, 2) ?? []);
  return { ids, ...(warning === undefined ? {} : { unread: warning }) };
}
