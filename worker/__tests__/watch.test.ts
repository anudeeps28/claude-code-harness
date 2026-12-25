import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HEALTHY_MS, TASKS_ROOT_PATH, watchProjects } from '../lib/watch.js';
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

function collector() {
  const changes: { change: WatchChange; at: number }[] = [];
  // The changes a file event gave: without the refresh the watcher sends itself, so a wait on these proves the OS watcher.
  const files = () => changes.filter((c) => c.change.relPath !== TASKS_ROOT_PATH);
  return { changes, files, onChange: (change: WatchChange) => changes.push({ change, at: Date.now() }) };
}

// The tests of what the OS watch reports: no refresh may stand in for it.
const OS_ONLY = { catchUpMs: [] };

// An OS watch that says nothing, as one that is not live yet does.
function silentWatcher(): fs.FSWatcher {
  const w = new EventEmitter() as unknown as fs.FSWatcher;
  (w as unknown as { close: () => void }).close = () => undefined;
  return w;
}

test('after a watch is armed or closed, every watched project is refreshed, for the changes lost then (AC4)', () => {
  const root = tempDir('worker-watch-');
  const [a, b] = [project(root, 'a'), project(root, 'b')];
  const spy = mock.method(fs, 'watch', () => silentWatcher());
  mock.timers.enable({ apis: ['setTimeout'] });
  const { changes, onChange } = collector();
  const watcher = watchProjects([a], onChange);
  // Which projects were refreshed since the last look, once all the waiting is over.
  const refreshed = (): string[] => {
    mock.timers.tick(60_000);
    const seen = changes.splice(0).map(({ change }) => change);
    assert.ok(seen.every((c) => c.relPath === 'tasks/'), 'only refreshes, as the watcher itself says nothing');
    return [...new Set(seen.map((c) => c.project))].sort();
  };
  try {
    assert.deepEqual(refreshed(), ['a'], 'armed at start');
    watcher.add(b);
    assert.deepEqual(changes, [], 'not at once: the watch is not live yet');
    assert.deepEqual(refreshed(), ['a', 'b'], 'the stream the watches share is rebuilt for an added one');
    watcher.remove('a');
    assert.deepEqual(refreshed(), ['b'], 'and for a removed one');
    watcher.add(a);
    watcher.close();
    assert.deepEqual(refreshed(), [], 'nothing after close');
  } finally {
    watcher.close();
    mock.timers.reset();
    spy.mock.restore();
    cleanup(root);
  }
});

test('the refreshes follow at the times given, and none with no times (AC4)', () => {
  const root = tempDir('worker-watch-');
  const p = project(root, 'timed');
  const spy = mock.method(fs, 'watch', () => silentWatcher());
  mock.timers.enable({ apis: ['setTimeout'] });
  const given = collector();
  const none = collector();
  const watchers = [watchProjects([p], given.onChange, { catchUpMs: [10] }), watchProjects([p], none.onChange, OS_ONLY)];
  try {
    mock.timers.tick(60_000);
    assert.equal(given.changes.length, 1, 'one time, one refresh');
    assert.equal(none.changes.length, 0, 'no time, no refresh');
  } finally {
    for (const watcher of watchers) watcher.close();
    mock.timers.reset();
    spy.mock.restore();
    cleanup(root);
  }
});

test('a watch that keeps failing refreshes every project after its first re-arm only (AC4, N5)', () => {
  const root = tempDir('worker-watch-');
  const [a, b] = [project(root, 'a'), project(root, 'b')];
  const armedOn = new Map<string, fs.FSWatcher>();
  const spy = mock.method(fs, 'watch', (folder: string) => {
    const watcher = silentWatcher();
    armedOn.set(folder, watcher);
    return watcher;
  });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { changes, onChange } = collector();
  const watcher = watchWithWarnings([a, b], onChange, { onWarning: () => undefined });
  // How often the healthy project `b` is refreshed when the watch of `a` fails, over the re-arm and the refreshes.
  const failure = (): number => {
    changes.splice(0);
    armedOn.get(path.join(a.path, 'tasks'))?.emit('error', new Error('watcher failed'));
    mock.timers.tick(2_000);
    mock.timers.tick(5_000);
    return changes.filter((c) => c.change.project === 'b').length;
  };
  try {
    mock.timers.tick(10_000);
    assert.deepEqual([failure(), failure(), failure()], [3, 0, 0], 'one streak of failures');
    mock.timers.tick(HEALTHY_MS + 1);
    assert.equal(failure(), 3, 'a failure after a healthy run starts a new streak');
  } finally {
    watcher.close();
    mock.timers.reset();
    spy.mock.restore();
    cleanup(root);
  }
});

test('a removed project stops streaming while a watched one still does (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'a');
  const b = project(root, 'b');
  const { changes, files, onChange } = collector();
  const watcher = watchProjects([a, b], onChange, OS_ONLY);
  try {
    await sleep(ARM_MS);
    touch(a);
    await waitFor(() => files().find((c) => c.change.project === 'a'), 3000, 'an event for the project before it is removed');
    watcher.remove('a');
    await sleep(ARM_MS);
    const removedAt = Date.now();
    touch(a);
    touch(b);
    await waitFor(() => files().find((c) => c.change.project === 'b' && c.at >= removedAt), 3000, 'the companion event for the still-watched project');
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
  const watcher = watchProjects([p], onChange, OS_ONLY);
  try {
    await sleep(ARM_MS);
    // One creation, then no further edit: the late-created folder itself must emit a change.
    touch(p, 'created.md', 'once');
    const seen = await waitFor(() => changes[0], 5000, 'an event for the file made in the late-created tasks/');
    assert.equal(seen.change.project, 'late');
    // Nothing watched the folder as the file was made, so only the refresh of the recovered tasks/ can tell of it.
    assert.equal(seen.change.relPath, 'tasks/');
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
  const watcher = watchProjects([p], main.onChange, OS_ONLY);
  try {
    await sleep(ARM_MS);
    const unsubscribe = watcher.subscribe(extra.onChange);
    touch(p);
    await waitFor(() => extra.files()[0], 3000, 'an event for the subscribed listener');
    await waitFor(() => main.files()[0], 3000, 'an event for the first listener');
    // Timing is the criterion: the first write's trailing events must have arrived before the unsubscribe.
    await sleep(500);
    unsubscribe();
    const mark = Date.now();
    touch(p);
    await waitFor(() => main.files().find((c) => c.at >= mark), 3000, 'an event for the first listener after the unsubscribe');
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
  const { changes, files, onChange } = collector();
  const watcher = watchProjects([p], onChange, OS_ONLY);
  try {
    await sleep(ARM_MS);
    touch(p);
    await waitFor(() => files()[0], 3000, 'an event before close');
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
  const { changes, files, onChange } = collector();
  const watcher = watchProjects([p], onChange, OS_ONLY);
  try {
    await sleep(ARM_MS);
    touch(p);
    await waitFor(() => files()[0], 3000, 'an event before the folder is deleted');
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

test('a newly armed watcher says once for each time given that tasks/ may have changed; a removed or closed one never does (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const kept = collector();
  const gone = collector();
  const watcher = watchProjects([], kept.onChange, { catchUpMs: [250] });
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
  const { files, onChange } = collector();
  // Started with no projects, so nothing is armed yet.
  const watcher = watchProjects([], onChange, OS_ONLY);
  try {
    const addedAt = Date.now();
    watcher.add(p);
    // The same ARM_MS the other tests use lets the OS watcher start; it is far under the 1 s retry tick.
    // Timing is the criterion: the event must arrive within 1000 ms of add(), before any retry tick could arm it.
    await sleep(ARM_MS);
    touch(p);
    const seen = await waitFor(() => files()[0], 3000, 'an event for the project added after start');
    assert.equal(seen.change.project, 'added');
    assert.ok(seen.at - addedAt < 1000, `the event came ${seen.at - addedAt} ms after add(), under 1000 ms`);
  } finally {
    watcher.close();
    cleanup(root);
  }
});

// fs.watch, wrapped so that from `deafen()` on no file event is delivered: the loss a change made just after a watcher
// is armed or closed can meet on macOS, made certain. Only what the watcher sends itself can then reach a listener.
function lossyWatch() {
  const realWatch = fs.watch;
  let deaf = false;
  const spy = mock.method(fs, 'watch', ((target: fs.PathLike, opts: fs.WatchOptions, listener: (event: string, filename: string) => void) =>
    realWatch(target, opts, (event, filename) => {
      if (!deaf) listener(event, String(filename));
    })) as unknown as typeof fs.watch);
  return { deafen: () => { deaf = true; }, restore: () => spy.mock.restore() };
}

const changeFor = (changes: readonly { change: WatchChange; at: number }[], id: string, since: number) =>
  changes.find((c) => c.change.project === id && c.change.relPath === TASKS_ROOT_PATH && c.at >= since);

test('a change lost just after a project is added still reaches the listeners (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'old');
  const b = project(root, 'new');
  const lossy = lossyWatch();
  const { changes, onChange } = collector();
  const watcher = watchProjects([a], onChange);
  try {
    await sleep(ARM_MS * 2);
    lossy.deafen();
    watcher.add(b);
    const writtenAt = Date.now();
    touch(b);
    await waitFor(() => changeFor(changes, 'new', writtenAt), 3000, 'a change for the project just added');
  } finally {
    watcher.close();
    lossy.restore();
    cleanup(root);
  }
});

test('a change lost in an already watched project when another is added still reaches the listeners (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'old');
  const b = project(root, 'new');
  const lossy = lossyWatch();
  const { changes, onChange } = collector();
  const watcher = watchProjects([a], onChange);
  try {
    await sleep(ARM_MS * 2);
    lossy.deafen();
    watcher.add(b);
    const writtenAt = Date.now();
    touch(a);
    await waitFor(() => changeFor(changes, 'old', writtenAt), 3000, 'a change for the project already watched');
  } finally {
    watcher.close();
    lossy.restore();
    cleanup(root);
  }
});

test('a change lost when a project is removed reaches the listeners, with nothing for the removed one (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'kept');
  const b = project(root, 'gone');
  const lossy = lossyWatch();
  const { changes, onChange } = collector();
  const watcher = watchProjects([a, b], onChange);
  try {
    await sleep(ARM_MS * 2);
    lossy.deafen();
    const removedAt = Date.now();
    watcher.remove('gone');
    touch(a);
    touch(b);
    await waitFor(() => changeFor(changes, 'kept', removedAt), 3000, 'a change for the project still watched');
    // Timing is the criterion: an absence needs a window.
    await sleep(600);
    assert.deepEqual(changes.filter((c) => c.change.project === 'gone' && c.at >= removedAt), [], 'nothing for the removed project');
  } finally {
    watcher.close();
    lossy.restore();
    cleanup(root);
  }
});

test('close and the removal of the last project leave no timer behind (AC4)', async () => {
  const root = tempDir('worker-watch-');
  const a = project(root, 'a');
  const b = project(root, 'b');
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const pending = new Set<unknown>();
  let made = 0;
  const set = mock.method(globalThis, 'setTimeout', ((work: () => void, ms: number) => {
    const timer: NodeJS.Timeout = realSet(() => {
      pending.delete(timer);
      work();
    }, ms);
    pending.add(timer);
    made += 1;
    return timer;
  }) as unknown as typeof setTimeout);
  const clear = mock.method(globalThis, 'clearTimeout', ((timer: NodeJS.Timeout) => {
    pending.delete(timer);
    realClear(timer);
  }) as unknown as typeof clearTimeout);
  try {
    // Nothing here awaits, so every timer counted is the watcher's own.
    watchProjects([a, b], () => undefined).close();
    assert.ok(made > 0, 'arming a watcher starts the refresh timer');
    assert.equal(pending.size, 0, 'close leaves no timer');
    const watcher = watchProjects([a], () => undefined);
    watcher.remove('a');
    assert.equal(pending.size, 0, 'removing the last project leaves no timer');
  } finally {
    set.mock.restore();
    clear.mock.restore();
    cleanup(root);
  }
});

// fs.watch, wrapped so that the watcher of `flaky` errors at once every time it is armed; any other folder is really watched.
function alwaysFailing(flaky: Project) {
  const realWatch = fs.watch;
  const spy = mock.method(fs, 'watch', ((target: fs.PathLike, ...rest: unknown[]) =>
    String(target).startsWith(flaky.path)
      ? failingWatcher()
      : (realWatch as unknown as (...args: unknown[]) => fs.FSWatcher)(target, ...rest)) as unknown as typeof fs.watch);
  return { restore: () => spy.mock.restore() };
}

for (const withHealthy of [false, true]) {
  const company = withHealthy ? 'beside a healthy project' : 'as the only project';
  test(`a project whose watcher errors after every arm still gets its changes, ${company} (AC4)`, async () => {
    const root = tempDir('worker-watch-');
    const flaky = project(root, 'flaky');
    const healthy = project(root, 'healthy');
    const failing = alwaysFailing(flaky);
    const { changes, onChange } = collector();
    const watcher = watchWithWarnings(withHealthy ? [flaky, healthy] : [flaky], onChange, { onWarning: () => undefined });
    try {
      const writtenAt = Date.now();
      touch(flaky);
      await waitFor(() => changeFor(changes, 'flaky', writtenAt), 3000, 'a tasks/ change for the project whose watcher keeps failing');
      const seen = changes.filter((c) => c.change.project === 'flaky').length;
      if (withHealthy) watcher.remove('flaky');
      else watcher.close();
      // Timing is the criterion: an absence needs a window, and the next re-arm was due 500 ms after the last one.
      await sleep(1000);
      assert.equal(changes.filter((c) => c.change.project === 'flaky').length, seen, 'nothing once it is removed or the watcher is closed');
    } finally {
      watcher.close();
      failing.restore();
      cleanup(root);
    }
  });
}
