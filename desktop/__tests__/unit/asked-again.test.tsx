// What was read stays in sight, with the problem beside it, when it cannot be read again (P8).
import { cleanup, render, waitFor } from '@testing-library/react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { SinceYouLeft } from '../../lib/renderer/focus/SinceYouLeft.js';

let close: (() => void) | undefined;
afterEach(() => {
  cleanup();
  close?.();
  close = undefined;
});

const event = (text: string) => ({ ts: '2026-12-23T10:00:00Z', project: 'docs', fid: 'F1', kind: 'done', text });

// A program in the worker's place: it answers /api/activity, or fails while `down`.
async function worker() {
  const state = { down: false };
  const server = http.createServer((req, res) => {
    const { searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
    const body = state.down ? { error: 'the worker is busy' } : { events: [event(searchParams.get('project') ?? 'All of them')] };
    res.writeHead(state.down ? 500 : 200, { 'access-control-allow-origin': '*', 'content-type': 'application/json' })
      .end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { state, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('a list that cannot be read again stays, with the problem said; another project\'s does not (P8)', async () => {
  const { state, address } = await worker();
  const view = render(<SinceYouLeft address={address} project={null} revision={0} />);
  const text = () => view.container.textContent ?? '';
  await waitFor(() => expect(text()).toContain('All of them'));

  state.down = true;
  view.rerender(<SinceYouLeft address={address} project={null} revision={1} />);
  await waitFor(() => expect(text()).toContain('What happened cannot be read. Trying again. the worker is busy'));
  expect(text()).toContain('All of them');

  view.rerender(<SinceYouLeft address={address} project="docs" revision={1} />);
  await waitFor(() => expect(text()).toContain('cannot be read'));
  expect(text()).not.toContain('All of them');
});
