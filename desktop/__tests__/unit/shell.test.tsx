// The header and the project rail around the screen. Labels and their order are DESIGN.md §3 and the
// prototype's, written out by hand.
import { cleanup, fireEvent, render, screen as page, waitFor } from '@testing-library/react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { App } from '../../lib/renderer/App.js';
import { openSession, tab } from './support/session-worker.js';

function onSystem(platform: 'macOS' | 'Windows'): void {
  Object.defineProperty(window.navigator, 'userAgentData', { value: { platform }, configurable: true });
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '';
  onSystem('macOS');
});
afterEach(cleanup);

const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const nameOf = (button: Element) => tidy(button.getAttribute('aria-label') ?? button.textContent);
const buttonsIn = (part: Element) => Array.from(part.querySelectorAll('button'));

function part(selector: string): Element {
  const found = document.querySelector(selector);
  expect(found, `the ${selector}`).not.toBeNull();
  return found!;
}

function button(area: Element, name: RegExp): HTMLButtonElement {
  const found = buttonsIn(area).filter((b) => name.test(nameOf(b)));
  expect(found.map(nameOf), `one button ${name} among ${buttonsIn(area).map(nameOf).join(' | ')}`).toHaveLength(1);
  return found[0]!;
}

// The buttons are there, each once, and in this order.
function inOrder(area: Element, names: readonly RegExp[]): HTMLButtonElement[] {
  const all = buttonsIn(area);
  const found = names.map((name) => button(area, name));
  const places = found.map((b) => all.indexOf(b));
  expect(places, `the order of ${names.join(', ')}`).toEqual([...places].sort((a, b) => a - b));
  return found;
}

// The text of the elements a control is described by: what a screen reader adds to its name.
function describedBy(control: Element): string {
  return tidy((control.getAttribute('aria-describedby') ?? '').split(' ')
    .map((id) => (id ? document.getElementById(id)?.textContent : ''))
    .join(' '));
}

test('header and rail hold every designed control, later ones disabled (AC7)', () => {
  render(<App />);
  const header = part('header');
  const rail = part('nav[aria-label="Projects"]');

  const [home, search, board, focus, newFeature, theme] = inOrder(header, [
    /^Harness home$/, /^Jump to, answer, or run…/, /^Board$/, /^Focus$/, /^New feature/, /^Switch to light mode$/,
  ]);
  expect(tidy(home!.textContent)).toContain('Harness');
  expect(tidy(search!.textContent)).toContain('⌘K');
  expect(board!.parentElement!.getAttribute('aria-label')).toBe('Home screen');

  expect(tidy(rail.textContent).startsWith('Projects on this Mac'), tidy(rail.textContent)).toBe(true);
  const [, newProject, homeRow, vision, completed, settings] = inOrder(rail, [
    /^All projects/, /^New project/, /^Home/, /^Vision & roadmap/, /^Completed/, /^Settings/,
  ]);

  for (const later of [search!, newFeature!, newProject!, vision!, completed!, settings!]) {
    expect(later.disabled, `${nameOf(later)} is disabled`).toBe(true);
    expect(later.getAttribute('title'), `${nameOf(later)}, to the mouse`).toBe('Not available yet');
    expect(describedBy(later), `${nameOf(later)}, to a screen reader`).toBe('Not available yet');
    const before = document.body.innerHTML;
    fireEvent.click(later);
    expect(document.body.innerHTML, `a click on ${nameOf(later)} changes nothing`).toBe(before);
  }
  for (const live of [home!, board!, focus!, theme!, homeRow!]) {
    expect(live.disabled, `${nameOf(live)} works`).toBe(false);
    const told = [live.textContent, live.getAttribute('title'), describedBy(live)].join(' ');
    expect(told, nameOf(live)).not.toContain('Not available yet');
  }

  expect(board!.getAttribute('aria-pressed')).toBe('true');
  expect(focus!.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(focus!);
  expect(focus!.getAttribute('aria-pressed')).toBe('true');
  expect(board!.getAttribute('aria-pressed')).toBe('false');

  const every = [...buttonsIn(header), ...buttonsIn(rail)];
  expect(every.length, 'companion: there are buttons to name').toBeGreaterThanOrEqual(12);
  expect(every.filter((b) => nameOf(b) === '').map((b) => b.outerHTML), 'buttons without a name').toEqual([]);
});

test('the window reads the system it runs on: Windows wording (AC3)', () => {
  onSystem('Windows');
  render(<App />);
  const search = tidy(button(part('header'), /^Jump to, answer, or run…/).textContent);
  expect(search).toContain('Ctrl K');
  expect(search).not.toContain('⌘');
  const rail = tidy(part('nav[aria-label="Projects"]').textContent);
  expect(rail).toContain('Projects on this PC');
  expect(rail).not.toContain('this Mac');
});

test('no prototype-only control (AC4)', () => {
  for (const system of ['macOS', 'Windows'] as const) {
    onSystem(system);
    const { unmount } = render(<App />);
    // The page has rendered, so what is missing below is missing on purpose.
    button(part('header'), /^Jump to, answer, or run…/);
    const text = tidy(document.body.textContent);
    console.log(`the page's text on ${system}:`, text);
    expect(text).not.toMatch(/Simulate the merge/i);
    const names = Array.from(document.querySelectorAll('button, [role="group"], [title]'))
      .flatMap((e) => [nameOf(e), e.getAttribute('title') ?? '']);
    expect(names.filter((n) => /^(Mac|Windows)$|platform wording|review toggle|simulat/i.test(n))).toEqual([]);
    unmount();
  }
});

test('no prototype-only control on the run screen either, and what is not built yet is greyed (AC1)', async () => {
  const closers: (() => Promise<void>)[] = [];
  try {
    await openSession({}, closers);
    // The tabs and the composer are there, so what is missing below is missing on purpose.
    await tab('Session');
    await waitFor(() => expect(document.querySelector('textarea'), 'the composer').not.toBeNull(), { timeout: 3_000 });
    const main = part('main');
    expect(tidy(main.textContent)).not.toMatch(/Simulate the merge|\(prototype\)/i);
    const names = buttonsIn(main).map(nameOf);
    expect(names).toEqual(expect.arrayContaining(['Send', 'Side chat: ask without interrupting the run']));
    expect(names.filter((n) => /review toggle|simulat/i.test(n))).toEqual([]);
    for (const later of buttonsIn(main).filter((b) => /^(Send|Side chat|Pause|Park|Dig deeper|See them over time)/.test(nameOf(b)))) {
      expect(later.disabled, `${nameOf(later)} is disabled`).toBe(true);
      expect(later.getAttribute('title'), nameOf(later)).toBe('Not available yet');
    }
  } finally {
    cleanup();
    for (const close of closers) await close();
  }
});

// A real program on a free port stands in for the worker. `hold` keeps its answers back until `release`.
async function healthServer(port = 0, hold = false) {
  const waiting: (() => void)[] = [];
  let held = hold;
  const server = http.createServer((_req, res) => {
    const answer = () => res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      .end('{"ok":true,"version":"0.1.0"}');
    if (held) waiting.push(answer);
    else answer();
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const release = () => { held = false; waiting.splice(0).forEach((answer) => answer()); };
  const close = async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, waiting, release, close };
}

const hidden = (element: Element) => element.closest('[hidden]') !== null;

test('while the worker does not answer its message stands in place of the screen (AC7)', async () => {
  let worker = await healthServer();
  const address = `http://127.0.0.1:${worker.port}`;
  const ready = `state=ready&worker=${encodeURIComponent(address)}`;
  try {
    window.location.hash = ready;
    render(<App />);
    const main = () => tidy(document.querySelector('main')?.textContent);
    const until = (check: () => void) => waitFor(check, { timeout: 10_000 });
    await until(() => expect(page.queryByText('Connected', { exact: true })).not.toBeNull());
    fireEvent.click(button(part('header'), /^Focus$/));
    const screen = part('main [data-screen]');
    expect(screen.getAttribute('data-screen')).toBe('focus');
    expect(hidden(screen), 'the screen shows while connected').toBe(false);

    await worker.close();
    window.location.hash = 'state=reconnecting&reason=crashed';
    await until(() => expect(main()).toContain('The worker stopped. Starting it again.'));
    expect(screen.isConnected, 'the screen is not thrown away').toBe(true);
    expect(hidden(screen), 'and it is hidden').toBe(true);
    part('header');
    part('nav[aria-label="Projects"]');

    // Electron says ready again, but the page has no answer of its own yet.
    worker = await healthServer(worker.port, true);
    window.location.hash = ready;
    await until(() => expect(worker.waiting.length, 'the page asks').toBeGreaterThan(0));
    expect(main()).toMatch(/Reconnecting/);
    expect(hidden(screen), 'no old screen before the fresh answer').toBe(true);

    worker.release();
    await until(() => expect(hidden(screen)).toBe(false));
    expect(part('main [data-screen]'), 'the same screen, so its place is kept').toBe(screen);
    expect(screen.getAttribute('data-screen')).toBe('focus');
    expect(main()).not.toMatch(/Reconnecting|The worker stopped/);
  } finally {
    await worker.close();
  }
  // Many waits of up to 10 s follow each other, over the app's own retry times.
}, 60_000);
