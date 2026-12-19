import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnWorker, request, tempHome, cleanup } from './helpers.js';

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
