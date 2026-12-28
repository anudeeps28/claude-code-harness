// Test helpers for the event stream: an SSE frame parser, an SSE client and small project builders (not a test file).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeFolder, tempDir, tokenFor, writeWhole } from './helpers.js';

export interface SseFrame {
  readonly event: string;
  readonly data: unknown;
  // performance.now() when the frame was completely received.
  readonly at: number;
}

// Incremental parser: `event:`/`data:` frames end at a blank line; a block of only `:` lines is a comment (a ping).
export class SseParser {
  readonly frames: SseFrame[] = [];
  readonly comments: { readonly text: string; readonly at: number }[] = [];
  private buffer = '';

  push(chunk: string, at: number): void {
    this.buffer += chunk.replace(/\r\n/g, '\n');
    let end = this.buffer.indexOf('\n\n');
    while (end !== -1) {
      this.block(this.buffer.slice(0, end), at);
      this.buffer = this.buffer.slice(end + 2);
      end = this.buffer.indexOf('\n\n');
    }
  }

  private block(text: string, at: number): void {
    const lines = text.split('\n').filter((l) => l !== '');
    if (lines.length === 0) return;
    if (lines.every((l) => l.startsWith(':'))) {
      for (const l of lines) this.comments.push({ text: l, at });
      return;
    }
    const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? 'message';
    const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    let parsed: unknown = data;
    try {
      parsed = JSON.parse(data);
    } catch {
      parsed = data;
    }
    this.frames.push({ event, data: parsed, at });
  }
}

export function now(): number {
  return performance.now();
}

// Polls `read` until it returns a value or `ms` passes; fails the test with `what` then.
export async function waitFor<T>(read: () => T | undefined, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) assert.fail(`${what} (not seen within ${ms} ms)`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export interface SseClient {
  readonly status: number;
  readonly contentType: string;
  readonly cacheControl: string;
  readonly parser: SseParser;
  close(): void;
}

// `given`: null sends no token, a string sends that one; by default the token of this port's worker is sent.
export function openEvents(port: number, urlPath = '/api/events', given?: string | null): Promise<SseClient> {
  return new Promise((resolve, reject) => {
    const parser = new SseParser();
    const token = given === undefined ? tokenFor(port) : given;
    const headers = { accept: 'text/event-stream', ...(token === undefined || token === null ? {} : { authorization: `Bearer ${token}` }) };
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => parser.push(chunk, now()));
      res.on('error', () => undefined);
      resolve({
        status: res.statusCode ?? 0,
        contentType: String(res.headers['content-type'] ?? ''),
        cacheControl: String(res.headers['cache-control'] ?? ''),
        parser,
        close: () => {
          req.destroy();
          res.destroy();
        },
      });
    });
    req.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ECONNRESET') return;
      reject(error);
    });
  });
}

export function featureState(stories: readonly string[], extraHeader = ''): string {
  return [
    '# Feature state - F1',
    '',
    'feature: F1',
    'title: Live feature',
    'plan-approved: yes',
    'base: main',
    'feature-branch: feature/F1-live',
    'phase: coding',
    'updated: 2026-12-10T10:00:00Z',
    'gate-shown: yes',
    ...(extraHeader === '' ? [] : [extraHeader]),
    '',
    '## Stories',
    '',
    ...stories,
    '',
  ].join('\n');
}

export const PENDING_S1 = 'story S1: status=pending title=First story blockers= attempts=0';
export const RUNNING_S1 = 'story S1: status=running step=code title=First story blockers= attempts=1';

export function featureStatePath(folder: string): string {
  return path.join(folder, 'tasks', 'features', 'F1', 'feature-state.md');
}

// A plain folder (no git) holding one Feature F1 with the given stories.
export function tempProject(name: string, stories: readonly string[]): string {
  const folder = makeFolder(tempDir('worker-live-'), name);
  fs.mkdirSync(path.join(folder, 'tasks', 'features', 'F1'), { recursive: true });
  writeWhole(featureStatePath(folder), featureState(stories));
  return folder;
}

export function writeProjectsFile(home: string, projects: readonly { id: string; path: string }[]): void {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects }));
}

// A Feature `fid` with the given stories, added to a project made by tempProject.
export function addFeature(folder: string, fid: string, stories: readonly string[]): string {
  const file = path.join(folder, 'tasks', 'features', fid, 'feature-state.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, featureState(stories).replace(/F1/g, fid));
  return file;
}

export function issueText(id: string, title: string): string {
  return ['---', `id: ${id}`, `title: ${title}`, 'state: open', 'labels: []', 'type: Feature', 'parent: null', 'assignee: null', 'blocked_by: []', 'created: 2026-12-01T09:00:00Z', 'closed: null', 'close_reason: null', '---', '', `Body of ${id}.`, ''].join('\n');
}
