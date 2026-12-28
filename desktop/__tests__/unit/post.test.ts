// @vitest-environment node
// What a press of a button sends the worker (story 6jG5GQRCQP6Hc7H2: AC14).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { createWorkerClient } from '../../lib/worker-client/index.js';

const ROUTE = '/api/features/proj/B1/finished?need=sample';

test('one press, one request (AC14)', async () => {
  const asked: { line: string; type: string | undefined; body: string }[] = [];
  let how: 'answer' | 'refuse' | 'silent' | 'drop' = 'answer';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => {
      asked.push({ line: `${req.method} ${req.url}`, type: req.headers['content-type'], body });
      if (how === 'silent') return;
      if (how === 'drop') { req.socket.destroy(); return; }
      const [status, text] = how === 'answer' ? [202, '{"fid":"B1"}'] : [409, '{"error":"sample: the card has changed"}'];
      res.writeHead(status as number, { 'content-type': 'application/json' }).end(text);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  // A short limit, so that the case with no answer does not take the app's own.
  const client = createWorkerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 500);
  const one = { line: `POST ${ROUTE}`, type: undefined, body: '' };
  try {
    expect(await client.post(ROUTE)).toEqual({ ok: true, data: { fid: 'B1' } });
    expect(asked, 'one request, with no body and no content type').toEqual([one]);

    how = 'refuse';
    expect(await client.post(ROUTE)).toEqual({ ok: false, status: 409, message: 'sample: the card has changed' });
    expect(asked).toHaveLength(2);

    how = 'drop';
    expect(await client.post(ROUTE)).toMatchObject({ ok: false, status: 0 });
    expect(asked, 'a dropped request is not sent again').toHaveLength(3);

    // Timing is the criterion: it runs into the client's own time limit.
    how = 'silent';
    const none = new Promise((done) => setTimeout(() => done('still waiting after 5 s'), 5_000).unref());
    expect(await Promise.race([client.post(ROUTE), none])).toMatchObject({ ok: false, status: 0 });
    expect(asked, 'nor is a slow one').toEqual([one, one, one, one]);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});
