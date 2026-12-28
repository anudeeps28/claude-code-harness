// The run screen is hidden, not thrown away, while the worker is down, so that its place is kept: what it shows of
// its Feature stays too (P8).
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { useDetail } from '../../lib/renderer/run/useDetail.js';
import { card } from './support/board-worker.js';
import { detailOf } from './support/run-worker.js';

let close: (() => void) | undefined;
afterEach(() => {
  cleanup();
  close?.();
  close = undefined;
});

test('the detail of the Feature in front stays while there is no worker to ask', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'application/json' })
      .end(JSON.stringify(detailOf(card('shop', 'mover', 'Mover'))));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const view = renderHook(({ at }: { at: string | undefined }) => useDetail(at, 'shop/mover', 0), { initialProps: { at: address as string | undefined } });
  await waitFor(() => expect(view.result.current.data).toBeDefined());
  view.rerender({ at: undefined });
  expect(view.result.current.data).toBeDefined();
});
