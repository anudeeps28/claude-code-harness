// What the step history tests share: a git project, the stand-in's script lines and the saved records (not a test file).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, request } from './helpers.js';
import { runProject, writeFeature } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { waitFor } from './sse.js';
import type { SseClient } from './sse.js';

export type Line = Readonly<Record<string, unknown>>;

export const RUNNING_AT_CODE = 'story S1: status=running step=code title=First story blockers= attempts=1';
const STEPS = 'tasks/features/F1/steps.jsonl';

export const stepsFile = (project: string, fid = 'F1'): string => path.join(project, 'tasks', 'features', fid, 'steps.jsonl');

// The whole lines of the file; none when there is no file.
function savedText(project: string): string {
  try {
    const text = fs.readFileSync(stepsFile(project), 'utf8');
    return text.slice(0, text.lastIndexOf('\n') + 1);
  } catch {
    return '';
  }
}

const saved = (project: string): Line[] =>
  savedText(project)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Line);

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until the file holds `count` records, then a little longer so that one too many would show.
export async function savedRecords(project: string, count: number): Promise<Line[]> {
  await waitFor(() => (saved(project).length >= count ? true : undefined), 30000, `${count} records in steps.jsonl`);
  await pause(500);
  return saved(project);
}

// A project that is a git repo. With `ignored`, git ignores tasks/, so the worker may write its step file there.
export function stepProject(state: string | null, ignored = true): string {
  const folder = runProject('proj');
  if (state !== null) writeFeature(folder, 'F1', { story: state });
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, '.gitignore'), ignored ? 'tasks/\n.claude/\n' : '.claude/\n');
  for (const name of ['src/a.txt', 'src/gen.txt', 'src/old.txt', 'dirty.txt', 'left.txt']) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), `${name}\n`);
  }
  // Where tasks/ is not ignored it is committed: a build starts only in a clean folder.
  git(folder, ['add', '.gitignore', 'src', 'dirty.txt', 'left.txt', ...(ignored ? [] : ['tasks'])]);
  git(folder, ['commit', '-q', '-m', 'base']);
  return folder;
}

// The lines `claude` prints.
export const INIT = { type: 'system', subtype: 'init', model: 'claude-test' };
export const SUB = { parent_tool_use_id: 'toolu_agent', subagent_type: 'story-builder', agent_id: 'agent-1' };
const MAIN = { parent_tool_use_id: null };
const assistant = (block: object, from: object = MAIN) => ({ emit: { type: 'assistant', message: { role: 'assistant', content: [block] }, ...from } });
export const says = (text: string, from?: object) => assistant({ type: 'text', text }, from);
export const thinks = (thinking: string, from?: object) => assistant({ type: 'thinking', thinking }, from);
export const calls = (id: string, name: string, input: object, from?: object) => assistant({ type: 'tool_use', id, name, input }, from);
export const answers = (id: string, content: string, isError = false, from: object = MAIN) => ({
  emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...from },
});
export const DONE = { emit: { type: 'result', subtype: 'success', result: 'done' } };
// The stand-in goes on only once the file holds `count` records: the worker has then looked at the folder too.
export const savedUpTo = (count: number) => ({ lines: STEPS, count });

export interface Page {
  readonly steps: readonly Line[];
  readonly next: number | null;
  readonly total: number;
}

export async function page(rig: Rig, query = '', fid = 'F1'): Promise<Page> {
  const reply = await request(rig.worker.port, 'GET', `/api/features/proj/${fid}/steps${query}`);
  assert.equal(reply.status, 200, `GET steps${query}: ${reply.text}`);
  return reply.json as Page;
}

export const stepFrames = (client: SseClient) => client.parser.frames.filter((frame) => frame.event === 'step');
