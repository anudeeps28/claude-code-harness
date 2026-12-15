// Reads <projectDir>/tasks/issues/<id>.md frontmatter. Never calls a tracker script or the network.
// Absent keys are '' (lists: []); items come back in numeric id order.
import fs from 'node:fs';
import path from 'node:path';
import { stripBom } from '../common.js';
import { checkedFolder, readFeatureText } from '../feature-file.js';

export interface TrackerItem {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly status: string;
  readonly type: string;
  readonly labels: readonly string[];
  readonly blockedBy: readonly string[];
}

function frontmatter(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  const lines = stripBom(text).split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return fields;
  for (const line of lines.slice(1)) {
    if (line.trim() === '---') break;
    const at = line.indexOf(':');
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return fields;
}

function list(value: string | undefined): string[] {
  const inner = (value ?? '').replace(/^\[/, '').replace(/\]$/, '');
  return inner.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter((s) => s !== '');
}

function toItem(text: string, fallbackId: string): TrackerItem {
  const f = frontmatter(text);
  const get = (key: string): string => f.get(key) ?? '';
  const unquote = (s: string): string => s.replace(/^"(.*)"$/, '$1');
  return {
    id: get('id') || fallbackId,
    title: unquote(get('title')),
    state: get('state'),
    status: get('status'),
    type: get('type'),
    labels: list(f.get('labels')),
    blockedBy: list(f.get('blocked_by')),
  };
}

export interface TrackerRead {
  readonly value: readonly TrackerItem[];
  // Labels are relative (tasks/issues/<name>) and carry the error code, never an absolute path.
  readonly warnings: readonly string[];
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'ERROR';
}

// One item, read through the shared reader: null with a warning when it is unreadable or a symlink (never followed).
function readOne(file: string, name: string): { item: TrackerItem | null; warning: string | null } {
  const read = readFeatureText(file, `tasks/issues/${name}`);
  if (read.text === null) return { item: null, warning: read.warning ?? null };
  return { item: toItem(read.text, name.slice(0, -3)), warning: null };
}

function listIssueNames(dir: string): { names: string[]; warnings: string[] } {
  try {
    return { names: fs.readdirSync(dir).filter((n) => n.endsWith('.md')), warnings: [] };
  } catch (error) {
    const code = codeOf(error);
    return { names: [], warnings: code === 'ENOENT' ? [] : [`tasks/issues cannot be read (${code})`] };
  }
}

export function readTrackerItemsChecked(projectDir: string): TrackerRead {
  const folder = checkedFolder(projectDir, 'issues');
  if (folder.dir === null) return { value: [], warnings: folder.warning === undefined ? [] : [folder.warning] };
  const listed = listIssueNames(folder.dir);
  const reads = listed.names.map((name) => readOne(path.join(folder.dir as string, name), name));
  const num = (id: string): number => (/^\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER);
  const items = reads.flatMap((r) => (r.item === null ? [] : [r.item]));
  return {
    value: [...items].sort((a, b) => num(a.id) - num(b.id) || a.id.localeCompare(b.id)),
    warnings: [...listed.warnings, ...reads.flatMap((r) => (r.warning === null ? [] : [r.warning]))],
  };
}

export function readTrackerItems(projectDir: string): readonly TrackerItem[] {
  return readTrackerItemsChecked(projectDir).value;
}
