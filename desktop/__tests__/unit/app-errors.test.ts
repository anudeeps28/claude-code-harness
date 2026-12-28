// @vitest-environment node
// The errors nobody caught. The process and the window's contents are the test's own emitters; the log is
// the real one, in a temporary folder.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { watchMainErrors, watchPageErrors } from '../../lib/main/app-errors.js';
import { createLog } from '../../lib/main/log.js';

let home: string;
let printed: string[];
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-errors-'));
  printed = [];
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { printed.push(parts.join(' ')); });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function subject() {
  const folder = path.join(home, 'logs');
  const log = createLog({ folder, version: '1.2.3', now: () => Date.now() });
  const file = path.join(folder, 'app.log');
  return { log, text: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') };
}

test('an error nobody caught is written whole, and the app goes on (AC2)', () => {
  const { log, text } = subject();
  const process = new EventEmitter();
  const exits: number[] = [];
  let windowOpen = true;
  watchMainErrors({ log, process, windowOpen: () => windowOpen, exit: (code) => exits.push(code) });

  const thrown = new Error('thrown and not caught', { cause: new Error('the cause below it') });
  // An emitter with no listener for an event does nothing with it, so what is written shows the listening.
  process.emit('uncaughtException', thrown);
  process.emit('unhandledRejection', new Error('rejected and not caught'));
  expect(text()).toMatch(/ app 1\.2\.3 app-error\b/);
  for (const part of ['thrown and not caught', 'the cause below it', 'rejected and not caught']) {
    expect(text(), part).toContain(part);
  }
  expect(text(), 'a line of the stack').toMatch(/^ {2,}at .+app-errors\.test/m);
  expect(exits, 'the app goes on').toEqual([]);

  windowOpen = false;
  process.emit('uncaughtException', new Error('before the window is there'));
  expect(exits).toEqual([1]);
  expect(text()).toContain('before the window is there');
  expect(printed.join('\n'), 'the reason is said').toContain('before the window is there');
});

test("the page's errors are written: its own marked ones whole, others by file and line only (AC2)", () => {
  const { log, text } = subject();
  const contents = new EventEmitter();
  watchPageErrors(contents, log);
  const source = 'app://harness/assets/index-abc.js';
  const say = (level: string, message: string, lineNumber: number) =>
    contents.emit('console-message', { level, message, lineNumber, sourceId: source });

  say('error', 'Harness page error: Error: the board broke\n    at draw (index-abc.js:5:9)', 1);
  say('error', 'could not show "the-title-of-a-plan"', 417);
  say('info', 'an ordinary line of the page', 8);
  contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 139 });

  expect(text()).toMatch(/ app 1\.2\.3 page-error\b/);
  expect(text()).toContain('the board broke');
  expect(text()).toContain('at draw (index-abc.js:5:9)');
  expect(text(), 'the file and line of the other error').toContain(source);
  expect(text()).toContain('417');
  expect(text()).not.toContain('the-title-of-a-plan');
  expect(text()).not.toContain('an ordinary line of the page');
  const gone = text().split('\n').find((line) => line.includes(' page-gone')) ?? '';
  expect(gone, "Electron's reason").toContain('crashed');
  expect(gone, 'the exit code').toContain('139');
});
