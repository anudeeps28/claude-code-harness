// What the window says about the worker. The sentences are the plan's, written out by hand.
import { cleanup, render, waitFor } from '@testing-library/react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { type ConnectionProps, ConnectionView, useShownState } from '../../lib/renderer/connection/Connection.js';

afterEach(cleanup);

// The two parts as the app puts them together.
function Connection(props: ConnectionProps) {
  return <ConnectionView {...props} shown={useShownState(props)} />;
}

const tidy = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();

const said = (props: ConnectionProps): string => {
  const { container, unmount } = render(<Connection {...props} />);
  const text = tidy(container.textContent);
  unmount();
  return text;
};

test('one message per reason, under Starting or Reconnecting (AC4)', () => {
  const error = 'stand-in: the disk is full';
  const sentences: Record<string, readonly string[]> = {
    'crashed': ['The worker stopped. Starting it again.'],
    'keeps-stopping': ['The worker keeps stopping. Harness keeps trying.'],
    'frozen': ['The worker stopped answering. Starting it again.'],
    'start-failed': ['The worker could not start. Harness keeps trying.'],
    'not-built': ['The worker is not built.', 'npm --prefix worker run build', 'and Harness connects by itself.'],
    'settings': ['The settings file cannot be read. Correct it, and Harness connects by itself.'],
    'too-old': ['The worker that is running is older than this app. Stop it, and Harness starts its own.'],
    'gone': ['Your worker stopped. Starting one.'],
    'not-answering': ['The worker that is running does not answer. Stop it, and Harness starts its own.'],
  };

  for (const [state, word] of [['starting', 'Starting'], ['reconnecting', 'Reconnecting']] as const) {
    const messages = Object.entries(sentences).map(([reason, parts]) => {
      const text = said({ state, reason, error });
      expect(text.startsWith(word), `${state} ${reason}: under ${word}, was "${text}"`).toBe(true);
      for (const part of parts) expect(text, `${state} ${reason}`).toContain(part);
      expect(text, `${state} ${reason}: the last error line`).toContain(error);
      expect(text).not.toMatch(/\bConnected\b|open it again|open Harness again|Close Harness/);
      expect(said({ state, reason }), `${reason}: with no error line`).not.toContain(error);
      return text;
    });
    expect(new Set(messages).size, 'no two reasons say the same').toBe(9);
    const alone = said({ state });
    expect(alone).toContain(word);
    expect(said({ state, reason: 'sample-unknown' }), 'an unknown reason shows the state alone').toBe(alone);
  }
});

// A real program on a free port stands in for the worker.
async function healthServer(port = 0) {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      .end('{"ok":true,"version":"0.1.0"}');
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const close = async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, asked, close };
}

test('Starting before the first answer, Reconnecting after it, never Connected while it is down (AC14)', async () => {
  let worker = await healthServer();
  const address = `http://127.0.0.1:${worker.port}`;
  try {
    const { container, rerender } = render(<Connection state="starting" />);
    const text = () => tidy(container.textContent);
    const says = (word: RegExp, label: string) => waitFor(() => expect(text(), label).toMatch(word), { timeout: 10_000 });
    expect(text(), 'before the first answer').toMatch(/Starting/);
    expect(text()).not.toMatch(/\bConnected\b/);

    rerender(<Connection state="ready" worker={address} />);
    await says(/\bConnected\b/, 'it answers');

    // Electron still says ready: the page notices by itself.
    await worker.close();
    await says(/Reconnecting/, "the page's own request is refused");
    expect(text()).not.toMatch(/\bConnected\b|Starting/);
    expect(worker.asked, 'the page asked the worker itself').toContain('GET /api/health');

    rerender(<Connection state="reconnecting" reason="crashed" />);
    expect(text()).toMatch(/Reconnecting/);
    expect(text()).not.toMatch(/\bConnected\b/);

    worker = await healthServer(worker.port);
    rerender(<Connection state="ready" worker={address} />);
    await says(/\bConnected\b/, 'it answers again');
  } finally {
    await worker.close();
  }
  // Three waits of up to 10 s follow each other.
}, 40_000);

test('the port variable and a window that starts no worker have their own words (AC4)', () => {
  const error = 'abc is not a worker port';
  const text = said({ state: 'starting', reason: 'port-variable', error });
  expect(text).toContain('HARNESS_WORKER_PORT is not a port number. Correct it, and open Harness again.');
  expect(text).toContain(error);
  expect(text).not.toContain('settings file');
  expect(said({ state: 'reconnecting', reason: 'no-worker' }))
    .toContain('No worker answers, and this window does not start one.');
});

// The reasons the app may not clear by itself, or not soon. The other three say it is already starting one.
const LASTING = [
  'keeps-stopping', 'start-failed', 'not-built', 'settings', 'port-variable', 'no-worker', 'too-old', 'not-answering',
];

test('a reason the app cannot clear names the log (AC5)', () => {
  // Characters that would change the page if the place were shown as HTML.
  const log = '/tmp/sample <b>home</b> & co/logs/app.log';
  for (const state of ['starting', 'reconnecting'] as const) {
    for (const reason of LASTING) {
      expect(said({ state, reason, log }), `${state} ${reason}`).toContain(`What happened is in ${log}.`);
      const without = said({ state, reason });
      expect(without, `${state} ${reason}: without a log`).toContain('No log could be written.');
      expect(without).not.toContain('What happened is in');
    }
    for (const reason of ['crashed', 'frozen', 'gone']) {
      const text = said({ state, reason, log });
      expect(text, `${state} ${reason}: its sentence is there`).toMatch(/Starting (it again|one)\./);
      expect(text, `${state} ${reason}`).not.toMatch(/What happened is in|No log could be written/);
    }
  }
});

const NOT_PROVEN = "A program answers in the worker's place, but cannot prove that it is yours. "
  + 'Harness did not give it your key. If you started it, for example an older worker, stop it, and Harness starts '
  + 'its own. If you did not, set another port in settings.json, and Harness uses that one.';

test('AC4 a program that cannot prove itself is said in these words, with where the log is', () => {
  for (const [state, word] of [['starting', 'Starting'], ['reconnecting', 'Reconnecting']] as const) {
    expect(said({ state, reason: 'not-proven', log: '/sample/logs/app.log' }))
      .toBe(`${word}${NOT_PROVEN}What happened is in /sample/logs/app.log.`);
  }
});
