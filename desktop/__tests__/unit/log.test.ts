// @vitest-environment node
// The app's own log, with real files in a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { createLog } from '../../lib/main/log.js';

const MB = 1024 * 1024;
const NOON = Date.UTC(2026, 11, 23, 12, 0, 0);
const FILES = ['app.3.log', 'app.2.log', 'app.1.log', 'app.log'];

let homes: readonly string[] = [];
function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-log-'));
  homes = [...homes, home];
  return home;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  homes = [];
});

function subject(home = tempHome()) {
  const clock = { time: NOON };
  const folder = path.join(home, 'logs');
  const log = createLog({ folder, version: '1.2.3', now: () => clock.time });
  const file = path.join(folder, 'app.log');
  const text = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  return { home, folder, file, log, clock, text };
}

// An error with a stack written by hand, so no number in it comes from where this file lies.
function sample(message: string, cause?: string): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause: sample(cause) });
  error.stack = `Error: ${message}\n    at sampleFrame (sample.js:1:1)`;
  return error;
}

const count = (text: string, part: string) => text.split(part).length - 1;

test('a line has the time, the version, the event and its facts, and the error moved in below (AC1)', () => {
  const { log, file, text } = subject();
  const error = Object.assign(sample('the disk is full', 'the volume is gone'), { output: 'what-hangs-on-it' });
  log.write('worker-crashed', { code: 7, lived: '42 s' }, error);
  log.write('app-closed');

  const lines = text().split('\n').filter((line) => line !== '');
  expect(lines[0] ?? '', 'the first line').toMatch(/^2026-12-23T12:00:00(\.000)?Z app 1\.2\.3 worker-crashed\b/);
  expect(lines[0]).toContain('7');
  expect(lines[0]).toContain('42 s');
  expect(lines.at(-1)).toMatch(/^2026-12-23T12:00:00(\.000)?Z app 1\.2\.3 app-closed\b/);
  const below = lines.slice(1, -1);
  expect(below.filter((line) => !line.startsWith('  ')), 'every line of the error is moved in').toEqual([]);
  for (const part of ['Error: the disk is full', 'at sampleFrame', 'Error: the volume is gone']) {
    expect(below.join('\n'), part).toContain(part);
  }
  expect(text()).not.toContain('what-hangs-on-it');
  expect(log.place()).toBe(file);
});

test("the access key in <HARNESS_HOME>/token is left out of what is written (AC3)", () => {
  const home = tempHome();
  const key = ['access', 'key', 'planted', '0123456789'].join('-');
  fs.writeFileSync(path.join(home, 'token'), `${key}\n`);
  const { log, text } = subject(home);
  log.write('app-error', { seen: `asked with ${key}` }, sample(`refused ${key} by the worker`));
  expect(text(), 'companion: the line is there').toContain('by the worker');
  expect(text()).not.toContain(key);
  expect(text()).toContain('[left out]');
});

test('the folder stays under 4 MB and the oldest file goes first (AC4)', () => {
  const { log, folder } = subject();
  const sizes = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
    .map((name) => [name, fs.statSync(path.join(folder, name)).size] as const);
  const filler = 'x'.repeat(1_000);
  // About 10 MB, all through one log, and the sizes are looked at on the way.
  for (let n = 1; n <= 10_000; n += 1) {
    log.write('worker-started', { mark: `entry-${n}.`, filler });
    if (n % 500 === 0) {
      for (const [name, size] of sizes()) expect(size, `${name} after ${n} lines`).toBeLessThanOrEqual(MB);
    }
  }
  console.log(`sizes after 10 MB of lines: ${sizes().map(([name, size]) => `${name}=${size}`).join(' ')}`);
  expect(sizes().map(([name]) => name).sort()).toEqual([...FILES].sort());
  expect(sizes().reduce((sum, [, size]) => sum + size, 0)).toBeLessThanOrEqual(4 * MB);

  const kept = FILES.flatMap((name) => [...fs.readFileSync(path.join(folder, name), 'utf8').matchAll(/entry-(\d+)\./g)]
    .map((found) => Number(found[1])));
  expect(kept.length, 'there are entries').toBeGreaterThan(2_000);
  expect(kept[0]!, 'the oldest ones are gone').toBeGreaterThan(1);
  expect(kept, 'from app.3.log to app.log: in order, nothing missing, up to the newest')
    .toEqual(Array.from({ length: kept.length }, (_, i) => 10_000 - kept.length + 1 + i));
  // 10,000 writes to the disk, which a virus scanner on Windows can make many times slower.
}, 60_000);

test('one entry is 64 KB at most and says when it was cut (AC4)', () => {
  const { log, text } = subject();
  log.write('app-error', {}, sample(`begin-${'y'.repeat(200_000)}`));
  expect(text(), 'the entry is there').toContain('begin-yyyy');
  expect(Buffer.byteLength(text())).toBeLessThanOrEqual(64 * 1024);
  expect(text()).toMatch(/\bcut\b/i);
});

test('the same error again is counted (AC4)', () => {
  const { log, clock, text } = subject();
  for (let n = 0; n < 100; n += 1) {
    log.write('app-error', {}, sample('the same trouble'));
    clock.time += 50;
  }
  expect(count(text(), 'Error: the same trouble'), 'written once within 10 s').toBe(1);

  // The 10 seconds themselves are the criterion.
  clock.time = NOON + 16_000;
  log.write('app-closed');
  log.write('app-error', {}, sample('the same trouble'));
  expect(text(), 'how often it came again is said').toMatch(/\b(99|100)\b/);
  expect(count(text(), 'Error: the same trouble'), 'written again after 10 s').toBeGreaterThanOrEqual(2);
  expect(count(text(), 'Error: the same trouble')).toBeLessThanOrEqual(3);
});

test('a log that cannot be written throws nothing, says so once, and is tried again (AC6)', () => {
  const said: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { said.push(parts.join(' ')); });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => { said.push(String(chunk)); return true; });

  const home = tempHome();
  const folder = path.join(home, 'logs');
  fs.writeFileSync(folder, 'a file where the folder should be');
  const { log, file, text } = subject(home);
  expect(() => { log.write('app-started'); log.write('worker-started'); log.write('worker-crashed', {}, sample('gone')); })
    .not.toThrow();
  expect(log.place(), 'no log is named').toBeNull();
  expect(said, 'said once on standard output').toHaveLength(1);
  expect(said[0]).toMatch(/log/i);
  expect(fs.readFileSync(folder, 'utf8')).toBe('a file where the folder should be');

  fs.rmSync(folder);
  log.write('worker-started', { mark: 'after-the-folder-came-back' });
  expect(text(), 'tried again with the next line').toContain('after-the-folder-came-back');
  expect(log.place()).toBe(file);

  // And it stops being writable while the app runs.
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, 'a file again');
  expect(() => log.write('worker-stopped')).not.toThrow();
  expect(log.place()).toBeNull();
});

test('a missing HARNESS_HOME is made with the log (AC6)', () => {
  const home = path.join(tempHome(), 'not', 'there', 'yet');
  const { log, file, text } = subject(home);
  log.write('app-started');
  expect(text()).toContain('app-started');
  expect(log.place()).toBe(file);
});

// Windows has no such modes: fs.chmod there sets nothing but read-only, and every file reads 666 or 444.
const NO_MODES = { skip: process.platform === 'win32' };
const modeOf = (file: string) => (fs.statSync(file).mode & 0o777).toString(8);

// A home as an earlier version left it: open to everybody.
function openHome(): string {
  const home = tempHome();
  fs.mkdirSync(path.join(home, 'logs'));
  for (const name of ['settings.json', 'logs/app.log', 'logs/app.1.log', 'logs/app.3.log', 'logs/worker.log']) {
    fs.writeFileSync(path.join(home, name), '');
    fs.chmodSync(path.join(home, name), 0o644);
  }
  for (const folder of [home, path.join(home, 'logs')]) fs.chmodSync(folder, 0o755);
  return home;
}

test('a home, a logs folder and a log the app makes are for their owner alone (P1)', NO_MODES, () => {
  const home = path.join(tempHome(), 'new');
  const { log, folder, file } = subject(home);
  log.write('app-started');
  expect([modeOf(home), modeOf(folder), modeOf(file)]).toEqual(['700', '700', '600']);
});

test('what was left open in the home of the harness is closed to others, and only that (P1)', NO_MODES, () => {
  const home = openHome();
  subject(home).log.closeToOthers(true);
  const at = (name: string) => modeOf(path.join(home, name));
  expect([at('.'), at('logs'), at('logs/app.log'), at('logs/app.1.log'), at('logs/app.3.log')])
    .toEqual(['700', '700', '600', '600', '600']);
  expect([at('settings.json'), at('logs/worker.log')], 'not the files the app writes').toEqual(['644', '644']);
});

test('a home the person chose keeps its folders as they are, and only the app\'s own logs are closed (P1)', NO_MODES, () => {
  const home = openHome();
  // Shared on purpose: the group may write, and what is made there stays the group's.
  for (const folder of [home, path.join(home, 'logs')]) fs.chmodSync(folder, 0o2775);
  subject(home).log.closeToOthers(false);
  const whole = (name: string) => (fs.statSync(path.join(home, name)).mode & 0o7777).toString(8);
  expect([whole('.'), whole('logs')], 'the folders').toEqual(['2775', '2775']);
  expect([whole('logs/app.log'), whole('logs/app.1.log'), whole('logs/app.3.log')]).toEqual(['600', '600', '600']);
  expect(whole('logs/worker.log'), 'not the files the app writes').toBe('644');
});

test('no link is followed when the home is closed to others (P1)', NO_MODES, () => {
  const real = openHome();
  const linked = path.join(tempHome(), 'linked');
  fs.symlinkSync(real, linked);
  subject(linked).log.closeToOthers(true);
  subject(linked).log.closeToOthers(false);
  expect(modeOf(path.join(real, 'logs', 'app.log')), 'behind a linked home').toBe('644');
  expect([modeOf(real), modeOf(path.join(real, 'logs'))], 'a linked home').toEqual(['755', '755']);

  const home = openHome();
  const elsewhere = path.join(tempHome(), 'elsewhere');
  fs.writeFileSync(elsewhere, '');
  fs.chmodSync(elsewhere, 0o644);
  fs.rmSync(path.join(home, 'logs', 'app.log'));
  fs.symlinkSync(elsewhere, path.join(home, 'logs', 'app.log'));
  subject(home).log.closeToOthers(true);
  expect(modeOf(elsewhere), 'a linked log').toBe('644');
  expect(modeOf(path.join(home, 'logs', 'app.1.log')), 'companion: the others are closed').toBe('600');
});

test("another user's files are left as they are (P1)", NO_MODES, () => {
  const home = openHome();
  const other = process.getuid!() + 1;
  vi.spyOn(process, 'getuid').mockReturnValue(other);
  subject(home).log.closeToOthers(true);
  expect([modeOf(home), modeOf(path.join(home, 'logs', 'app.log'))]).toEqual(['755', '644']);
});

test('a mode that cannot be changed is logged and stops nothing (P1)', NO_MODES, () => {
  const home = openHome();
  vi.spyOn(fs, 'fchmodSync').mockImplementation(() => { throw new Error('EPERM: not permitted here'); });
  const { log, text } = subject(home);
  expect(() => log.closeToOthers(true)).not.toThrow();
  expect(text()).toMatch(/ home-left-open\n {2}Error: EPERM: not permitted here/);
});

test('the log knows no network (AC3)', () => {
  const main = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'main');
  const imports = (name: string) => [...fs.readFileSync(path.join(main, name), 'utf8')
    .matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm)].map((found) => found[1]!);
  expect(imports('log.ts'), 'companion: it writes files and filters them')
    .toEqual(expect.arrayContaining(['node:fs', './log-filter.js']));
  for (const name of ['log.ts', 'log-filter.ts']) {
    const source = fs.readFileSync(path.join(main, name), 'utf8');
    expect(imports(name).filter((from) => !['node:fs', 'node:path', './log-filter.js'].includes(from)), name).toEqual([]);
    expect(source, name).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/);
  }
});

test('a rotation that fails loses no older log (AC4)', () => {
  const { folder, home } = subject();
  const older = ['app.1.log', 'app.2.log', 'app.3.log'];
  fs.mkdirSync(folder, { recursive: true });
  // Which file cannot be renamed, as one held open on Windows cannot.
  for (const held of ['app.log', 'app.1.log']) {
    for (const name of older) fs.writeFileSync(path.join(folder, name), `kept-${name}`);
    fs.writeFileSync(path.join(folder, 'app.log'), 'x'.repeat(MB));
    const real = fs.renameSync;
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(from)) === held) throw new Error('EPERM: held open');
      real(from, to);
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { log } = subject(home);
    for (let n = 0; n < 5; n += 1) log.write('worker-started', { n });
    expect(rename, 'companion: a rotation was tried').toHaveBeenCalled();
    rename.mockRestore();
    expect(older.map((name) => fs.readFileSync(path.join(folder, name), 'utf8')), `${held} held`)
      .toEqual(older.map((name) => `kept-${name}`));
    expect(fs.statSync(path.join(folder, 'app.log')).size, `${held} held: the current file`).toBe(MB);
  }
});
