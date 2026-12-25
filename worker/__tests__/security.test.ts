import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnWorker, request, tempHome, tokenFor, cleanup } from './helpers.js';

test('a foreign Host or Origin is refused and no CORS header is sent (AC5)', async () => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  const { port } = worker;
  try {
    // The Host header is set by hand through node:http (fetch would rewrite it).
    const foreignHost = await request(port, 'GET', '/api/health', { headers: { Host: `evil.example:${port}` } });
    assert.equal(foreignHost.status, 403, 'foreign Host');
    assert.equal(typeof (foreignHost.json as { error?: unknown } | null)?.error, 'string');

    // A good Host with a foreign Origin: only the Origin can be the reason for the 403.
    const foreignOrigin = await request(port, 'GET', '/api/health', {
      headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example' },
    });
    assert.equal(foreignOrigin.status, 403, 'foreign Origin');

    const ok = await request(port, 'GET', '/api/health', { headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(ok.status, 200, 'loopback Host');
    assert.equal(ok.headers['access-control-allow-origin'], undefined, 'no CORS header on a normal reply');
    assert.equal(foreignOrigin.headers['access-control-allow-origin'], undefined, 'no CORS header on a refusal');

    const localhost = await request(port, 'GET', '/api/health', {
      headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}` },
    });
    assert.equal(localhost.status, 200, 'localhost Host and Origin are loopback too');
    const loopbackOrigin = await request(port, 'GET', '/api/health', {
      headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(loopbackOrigin.status, 200, 'loopback Origin');
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});

const APP = 'app://harness';

// The status and headers of the event stream, which never ends by itself.
function streamHead(port: number, origin?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const headers = { Authorization: `Bearer ${tokenFor(port) ?? ''}`, ...(origin === undefined ? {} : { Origin: origin }) };
    const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers }, (res) => {
      resolve({ status: res.statusCode ?? 0, headers: res.headers });
      req.destroy();
    });
    req.on('error', reject);
  });
}

test("app://harness is the one foreign origin let in (AC6)", async () => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  const { port } = worker;
  const from = (origin: string, urlPath = '/api/health', method = 'GET') =>
    request(port, method, urlPath, { headers: { Origin: origin } });
  const cors = (headers: http.IncomingHttpHeaders) =>
    [headers['access-control-allow-origin'], headers['vary']];
  try {
    const ok = await from(APP);
    assert.equal(ok.status, 200, 'the app on a normal reply');
    assert.deepEqual(cors(ok.headers), [APP, 'Origin']);

    for (const [urlPath, method, status] of [
      ['/api/nothing', 'GET', 404],
      ['/api/health', 'POST', 405],
      ['/api/board?project=nobody', 'GET', 404],
    ] as const) {
      const failed = await from(APP, urlPath, method);
      assert.equal(failed.status, status, `the app on ${method} ${urlPath}`);
      assert.deepEqual(cors(failed.headers), [APP, 'Origin'], `the header on a ${status}`);
    }

    const stream = await streamHead(port, APP);
    assert.equal(stream.status, 200, 'the app on the stream');
    assert.match(String(stream.headers['content-type']), /^text\/event-stream/);
    assert.deepEqual(cors(stream.headers), [APP, 'Origin']);

    for (const origin of ['app://other', 'null', 'http://evil.example', 'app://harness.evil', 'app://harness:80', 'APP://HARNESS']) {
      const refused = await from(origin);
      assert.equal(refused.status, 403, origin);
      assert.equal(refused.headers['access-control-allow-origin'], undefined, `no CORS header for ${origin}`);
      const refusedStream = await streamHead(port, origin);
      assert.equal(refusedStream.status, 403, `${origin} on the stream`);
      assert.equal(refusedStream.headers['access-control-allow-origin'], undefined);
    }

    // The app's origin does not excuse a foreign Host.
    const foreignHost = await request(port, 'GET', '/api/health', { headers: { Host: `evil.example:${port}`, Origin: APP } });
    assert.equal(foreignHost.status, 403, 'a foreign Host with the app origin');

    for (const origin of [undefined, `http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      const local = await request(port, 'GET', '/api/health', origin === undefined ? {} : { headers: { Origin: origin } });
      assert.equal(local.status, 200, `loopback: ${origin ?? 'no Origin'}`);
      assert.equal(local.headers['access-control-allow-origin'], undefined, 'no CORS header for a loopback caller');
    }
    assert.equal((await streamHead(port)).headers['access-control-allow-origin'], undefined, 'nor on its stream');
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});
