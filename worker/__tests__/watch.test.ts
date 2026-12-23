import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { watchProjects } from '../lib/watch.js';
import type { ProjectWatcher, WatchChange } from '../lib/watch.js';
import type { Project } from '../lib/projects.js';
import { cleanup, makeFolder, tempDir } from './helpers.js';
import { waitFor } from './sse.js';

// Timing is the criterion in places below: a watcher needs a moment to be armed, and an absence needs a window.
const ARM_MS = 300;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// watchProjects' warning hook: an `onWarning` option in a third argument (the code job adds it; until then it is ignored).
interface WatchOptions {
  readonly onWarning: (message: string) => void;
}
const watchWithWarnings = watchProjects as unknown as (
  projects: readonly Project[],
  onChange: (change: WatchChange) => void,
  options: WatchOptions,
) => ProjectWatcher;

function project(root: string, id: string, withTasks = true): Project {
  const folder = makeFolder(root, id);
  if (withTasks) fs.mkdirSync(path.join(folder, 'tasks', 'features', 'F1'), { recursive: true });
  return { id, path: folder };
}

function touch(p: Project, name = 'feature-state.md', text = String(Math.random())): string {
  const file = path.join(p.path, 'tasks', 'features', 'F1', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// True for a change that reports the written file itself: never the synthetic `tasks/` one, which needs no write.
const wrote = (c: { change: WatchChange }, name = 'feature-state.md') => c.change.relPath === `tasks/features/F1/${name}`;

function collector() {
  const changes: { change: WatchChange; at: number }[] = [];
  return { changes, onChange: (change: WatchChange) => changes.push({ change, at: Date.now() }) };
}

test('a removed project stops streaming while a watched one still does (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'a');
  const b = project(root, 'b');
  const { changes, onChange } = collector();
  const watcher = watchProjects([a, b], onChange);
  try {
    await sleep(ARM_MS);
    touch(a);
    await waitFor(() => changes.find((c) => c.change.project === 'a' && wrote(c)), 3000, 'an event for the project before it is removed');
    watcher.remove('a');
    await sleep(ARM_MS);
    const removedAt = Date.now();
    touch(a);
    touch(b);
    await waitFor(() => changes.find((c) => c.change.project === 'b' && c.at >= removedAt && wrote(c)), 3000, 'the companion event for the still-watched project');
    // Timing is the criterion: a removed project's late event would show within this window.
    await sleep(2000);
    const late = changes.filter((c) => c.change.project === 'a' && c.at >= removedAt);
    assert.equal(late.length, 0, 'a removed project emits nothing for 2 s');
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('a project whose tasks/ is created later is watched without another edit (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'late', false);
  const { changes, onChange } = collector();
  const watcher = watchProjects([p], onChange);
  try {
    await sleep(ARM_MS);
    // One creation, then no further edit: the late-created folder itself must emit a change.
    touch(p, 'created.md', 'once');
    const seen = await waitFor(() => changes[0], 5000, 'an event for the file made in the late-created tasks/');
    assert.equal(seen.change.project, 'late');
    assert.ok(seen.change.relPath.startsWith('tasks/'), `relPath ${seen.change.relPath} starts with tasks/`);
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('subscribe and unsubscribe add and remove a listener (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'subs');
  const main = collector();
  const extra = collector();
  const watcher = watchProjects([p], main.onChange);
  try {
    await sleep(ARM_MS);
    const unsubscribe = watcher.subscribe(extra.onChange);
    touch(p);
    await waitFor(() => extra.changes.find((c) => wrote(c)), 3000, 'an event for the subscribed listener');
    await waitFor(() => main.changes.find((c) => wrote(c)), 3000, 'an event for the first listener');
    // Timing is the criterion: the first write's trailing events must have arrived before the unsubscribe.
    await sleep(500);
    unsubscribe();
    const mark = Date.now();
    touch(p);
    await waitFor(() => main.changes.find((c) => c.at >= mark && wrote(c)), 3000, 'an event for the first listener after the unsubscribe');
    // Timing is the criterion: an absence needs a window.
    await sleep(500);
    assert.equal(extra.changes.filter((c) => c.at >= mark).length, 0, 'an unsubscribed listener hears nothing more');
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('close leaves no further events (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'closing');
  const { changes, onChange } = collector();
  const watcher = watchProjects([p], onChange);
  try {
    await sleep(ARM_MS);
    touch(p);
    await waitFor(() => changes.find((c) => wrote(c)), 3000, 'an event before close');
    watcher.close();
    const seen = changes.length;
    touch(p);
    // Timing is the criterion: an absence needs a window.
    await sleep(1500);
    assert.equal(changes.length, seen, 'no event after close');
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('events resume after tasks/ is deleted and created again (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'recreated');
  const { changes, onChange } = collector();
  const watcher = watchProjects([p], onChange);
  try {
    await sleep(ARM_MS);
    touch(p);
    await waitFor(() => changes.find((c) => wrote(c)), 3000, 'an event before the folder is deleted');
    fs.rmSync(path.join(p.path, 'tasks'), { recursive: true, force: true });
    await sleep(ARM_MS);
    const mark = Date.now();
    // Edits keep coming until one is heard: the watcher may need up to a retry interval to be re-armed.
    const deadline = Date.now() + 8000;
    let n = 0;
    while (!changes.some((c) => c.at >= mark && c.change.relPath.endsWith('again.md')) && Date.now() < deadline) {
      touch(p, 'again.md', `edit ${n++}`);
      await sleep(200);
    }
    assert.ok(
      changes.some((c) => c.at >= mark && c.change.relPath.endsWith('again.md')),
      'a file written in the re-created tasks/ gives an event',
    );
  } finally {
    watcher.close();
    cleanup(root);
  }
});

// A watcher stand-in that errors a moment after it is made.
function failingWatcher(): fs.FSWatcher {
  const w = new EventEmitter() as unknown as fs.FSWatcher;
  (w as unknown as { close: () => void }).close = () => undefined;
  setImmediate(() => w.emit('error', new Error('watcher failed')));
  return w;
}

test('a failure that is not "missing" warns once, not once a second (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'broken');
  // Portable cause: fs.watch itself throws EACCES (not ENOENT) on every platform. A real ENOTDIR is not reliable on Windows.
  const spy = mock.method(fs, 'watch', () => {
    throw Object.assign(new Error('EACCES: permission denied, watch'), { code: 'EACCES' });
  });
  const warnings: string[] = [];
  const watcher = watchWithWarnings([p], () => undefined, { onWarning: (message) => warnings.push(message) });
  try {
    // Timing is the criterion: the retry runs every second, so 2.5 s would show two or three warnings.
    await sleep(2500);
    assert.ok(spy.mock.callCount() >= 2, 'the watcher kept retrying');
    assert.equal(warnings.length, 1, `exactly one warning, got ${warnings.length}: ${warnings.join(' | ')}`);
  } finally {
    watcher.close();
    spy.mock.restore();
    cleanup(root);
  }
});

test('a real non-ENOENT failure (ENOTDIR) warns once (AC4)', { skip: process.platform === 'win32' ? 'ENOTDIR from fs.watch is not reliable on Windows; the mocked EACCES test above covers it there' : false }, async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'broken', false);
  // Watching <project>/tasks fails with ENOTDIR when the project path is a regular file.
  fs.rmSync(p.path, { recursive: true, force: true });
  fs.writeFileSync(p.path, 'not a folder');
  const warnings: string[] = [];
  const watcher = watchWithWarnings([p], () => undefined, { onWarning: (message) => warnings.push(message) });
  try {
    await sleep(2500);
    assert.equal(warnings.length, 1, `exactly one warning, got ${warnings.length}: ${warnings.join(' | ')}`);
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('a tasks that is a file, not a folder, warns once on every platform (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'filetasks', false);
  // fs.watch on a regular file succeeds on Linux (inotify), so this is the watcher's own folder check.
  fs.writeFileSync(path.join(p.path, 'tasks'), 'not a folder');
  const warnings: string[] = [];
  const watcher = watchWithWarnings([p], () => undefined, { onWarning: (message) => warnings.push(message) });
  try {
    await sleep(2500);
    assert.equal(warnings.length, 1, `exactly one warning, got ${warnings.length}: ${warnings.join(' | ')}`);
    assert.match(warnings[0] ?? '', /not a directory/i);
  } finally {
    watcher.close();
    cleanup(root);
  }
});

test('a watcher that errors again and again is re-armed with a back-off (AC4, N5)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'flaky');
  const spy = mock.method(fs, 'watch', () => failingWatcher());
  const watcher = watchWithWarnings([p], () => undefined, { onWarning: () => undefined });
  try {
    // Timing is the criterion: the rate of restarts over a window.
    await sleep(1500);
    const starts = spy.mock.callCount();
    assert.ok(starts <= 6, `${starts} watcher starts in 1.5 s, expected a few at most`);
  } finally {
    watcher.close();
    spy.mock.restore();
    cleanup(root);
  }
});

// A write made just after fs.watch returns can go unreported (macOS), so a new watcher owes one "look at all of tasks/".
const rootChanges = (changes: readonly { change: WatchChange }[]) => changes.filter((c) => c.change.relPath === 'tasks/').length;

test('a newly armed watcher says once that tasks/ may have changed; a removed or closed one never does (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const kept = collector();
  const gone = collector();
  const watcher = watchProjects([], kept.onChange);
  const closed = watchProjects([project(root, 'closed')], gone.onChange);
  try {
    closed.close();
    watcher.subscribe(gone.onChange);
    watcher.add(project(root, 'removed'));
    watcher.remove('removed');
    // Nothing is written from here on.
    watcher.add(project(root, 'quiet'));
    await waitFor(() => (rootChanges(kept.changes) > 0 ? true : undefined), 1500, 'the tasks/ change after add()');
    // Timing is the criterion: a second one, or one for a removed or closed watcher, would show in this window.
    await sleep(1000);
    assert.equal(rootChanges(kept.changes), 1, 'exactly one tasks/ change');
    assert.deepEqual([...new Set(gone.changes.map((c) => c.change.project))], ['quiet'], 'none for a removed or closed watcher');
  } finally {
    watcher.close();
    closed.close();
    cleanup(root);
  }
});

test('a watcher armed again after an error says it once more when it has settled (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'rearmed');
  // Stand-ins that report no file, the first one erroring: every change seen comes from the watcher module itself.
  const quiet = () => Object.assign(new EventEmitter(), { close: () => undefined }) as unknown as fs.FSWatcher;
  let starts = 0;
  const spy = mock.method(fs, 'watch', () => (starts++ === 0 ? failingWatcher() : quiet()));
  const { changes, onChange } = collector();
  const watcher = watchWithWarnings([p], onChange, { onWarning: () => undefined });
  try {
    // Two: one as it is armed again (what was missed while it was down), one after it has settled.
    await waitFor(() => (rootChanges(changes) >= 2 ? true : undefined), 1500, 'both tasks/ changes after the re-arm');
  } finally {
    watcher.close();
    spy.mock.restore();
    cleanup(root);
  }
});

test('a project added after start is watched at once (K2, AC4)', async () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'added');
  const { changes, onChange } = collector();
  // Started with no projects, so nothing is armed yet.
  const watcher = watchProjects([], onChange);
  try {
    const addedAt = Date.now();
    watcher.add(p);
    // The same ARM_MS the other tests use lets the OS watcher start; it is far under the 1 s retry tick.
    // Timing is the criterion: the event must arrive within 1000 ms of add(), before any retry tick could arm it.
    await sleep(ARM_MS);
    touch(p);
    const seen = await waitFor(() => changes.find((c) => wrote(c)), 3000, 'an event for the file written after add()');
    assert.equal(seen.change.project, 'added');
    assert.ok(seen.at - addedAt < 1000, `the event came ${seen.at - addedAt} ms after add(), under 1000 ms`);
  } finally {
    watcher.close();
    cleanup(root);
  }
});
