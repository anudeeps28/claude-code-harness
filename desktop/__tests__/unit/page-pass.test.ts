// @vitest-environment node
// What is put on the page's requests to the worker. Electron's side is stood in for: a `webRequest` that keeps the
// listeners it is given, a proof that answers as the test says, and a count of the closed connections.
import type { WebRequest } from 'electron';
import { expect, test } from 'vitest';
import { sendWorkerPass } from '../../lib/main/page-pass.js';

const WORKER = 'http://127.0.0.1:4100';

interface Sent { readonly cancel?: boolean; readonly requestHeaders?: Record<string, string> }
type Listener = (details: unknown, send?: (sent: Sent) => void) => void;

function page() {
  const listeners = new Map<string, Listener>();
  const webRequest = Object.fromEntries(['onBeforeSendHeaders', 'onCompleted', 'onErrorOccurred']
    .map((name) => [name, (listener: Listener) => { listeners.set(name, listener); }])) as unknown as WebRequest;
  // The pass the worker on the port would prove now, and the one held.
  const worker = { pass: 'pass-1' as string | null, held: null as string | null, asked: 0 };
  const proof = {
    probe: async () => 'usable' as const,
    passFor: async () => {
      if (worker.held === null) {
        worker.asked += 1;
        worker.held = worker.pass;
      }
      return worker.held;
    },
    drop: (pass?: string) => {
      if (pass === undefined || worker.held === pass) worker.held = null;
    },
  };
  // Each close waits until the test lets it end.
  const closes: (() => void)[] = [];
  sendWorkerPass(webRequest, proof, () => WORKER, () => new Promise<void>((done) => { closes.push(done); }));
  const released: { readonly id: number; readonly sent: Sent }[] = [];
  let count = 0;
  const request = (route = '/api/board') => {
    const id = (count += 1);
    listeners.get('onBeforeSendHeaders')!(
      { id, url: `${WORKER}${route}`, requestHeaders: {} }, (sent) => released.push({ id, sent }));
    return id;
  };
  const completed = (id: number, statusCode: number, route = '/api/board') =>
    listeners.get('onCompleted')!({ id, statusCode, url: `${WORKER}${route}` });
  const failed = (id: number) => listeners.get('onErrorOccurred')!({ id, url: `${WORKER}/api/board` });
  const bearer = (id: number) => released.find((one) => one.id === id)?.sent.requestHeaders?.['Authorization'];
  return { worker, closes, released, request, completed, failed, bearer };
}

const settled = () => new Promise((done) => setImmediate(done));

test('AC9 the pass is dropped when the worker refuses it, and asked for again', async () => {
  const p = page();
  const first = p.request();
  await settled();
  expect(p.bearer(first)).toBe('Bearer pass-1');
  p.completed(first, 200);
  const second = p.request();
  await settled();
  expect(p.worker.asked, 'a good answer keeps the pass').toBe(1);
  p.worker.pass = 'pass-2';
  p.completed(second, 401);
  const third = p.request();
  await settled();
  expect(p.worker.asked).toBe(2);
  p.closes.forEach((end) => end());
  await settled();
  expect(p.bearer(third)).toBe('Bearer pass-2');
});

test('AC9 a late failure of an old pass does not drop a newer one', async () => {
  const p = page();
  const old = p.request();
  const other = p.request();
  await settled();
  p.failed(other);
  p.worker.pass = 'pass-2';
  p.request();
  await settled();
  expect(p.worker.held).toBe('pass-2');
  p.failed(old);
  expect(p.worker.held, 'the newer pass is still held').toBe('pass-2');
});

test('AC2 a request without a proven worker is cancelled', async () => {
  const p = page();
  p.worker.pass = null;
  const id = p.request();
  await settled();
  expect(p.released).toEqual([{ id, sent: { cancel: true } }]);
});

test('AC6 the open connections are closed once before the first request of a new pass, and at no other time', async () => {
  const p = page();
  const first = p.request();
  await settled();
  expect(p.bearer(first), 'the first pass goes at once').toBe('Bearer pass-1');
  // The same worker proves itself again after a stream ended.
  const stream = p.request('/api/events');
  await settled();
  p.completed(stream, 200, '/api/events');
  const again = p.request();
  await settled();
  expect(p.bearer(again)).toBe('Bearer pass-1');
  expect(p.closes, 'nothing was closed for the same pass').toHaveLength(0);

  p.worker.pass = 'pass-2';
  p.worker.held = null;
  const waiting = [p.request(), p.request()];
  await settled();
  expect(p.closes, 'one close for all of them').toHaveLength(1);
  expect(waiting.map(p.bearer), 'none goes before the close has ended').toEqual([undefined, undefined]);
  p.closes[0]!();
  await settled();
  expect(waiting.map(p.bearer)).toEqual(['Bearer pass-2', 'Bearer pass-2']);
  const later = p.request();
  await settled();
  expect(p.bearer(later)).toBe('Bearer pass-2');
  expect(p.closes).toHaveLength(1);
});
