import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnWorker, spawnWorkerExpectExit, request, tempHome, cleanup } from './helpers.js';

interface Candidate {
  readonly address: string;
  readonly label: string;
}

// fe80::/10: first 10 bits are 1111111010, so the second hextet is 0x80..0xbf in its top byte.
function isLinkLocalV6(info: os.NetworkInterfaceInfo): boolean {
  if (info.family !== 'IPv6') return false;
  const first = parseInt(info.address.split(':')[0] || '0', 16);
  return (first & 0xffc0) === 0xfe80;
}

// Every non-internal address of this machine, with the interface scope for IPv6 link-local ones.
function networkAddresses(): Candidate[] {
  const found: Candidate[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.internal) continue;
      if (isLinkLocalV6(info)) {
        // fe80::/10 is not a routable network address and can time out instead of refusing.
        console.log(`skipped link-local ${info.address}%${name}`);
        continue;
      }
      found.push({ address: info.address, label: `${name} ${info.address}` });
    }
  }
  return found;
}

function connectCode(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(5000, () => {
      socket.destroy();
      resolve('ETIMEDOUT');
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve('CONNECTED');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? String(error)));
  });
}

test('health answers on 127.0.0.1 and the network address refuses (AC1)', async (t) => {
  const home = tempHome();
  const worker = await spawnWorker({ home });
  try {
    const reply = await request(worker.port, 'GET', '/api/health');
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.json, { ok: true, version: '0.1.0' });

    const addresses = networkAddresses();
    if (addresses.length === 0) {
      t.skip('did not run: no non-loopback address');
      return;
    }
    for (const candidate of addresses) {
      const code = await connectCode(candidate.address, worker.port);
      console.log(`network address ${candidate.label} port ${worker.port}: ${code}`);
      assert.equal(code, 'ECONNREFUSED', `${candidate.label} must refuse the worker's port`);
    }
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});

test('settings.json is created with port 4000 and the env port wins (AC4)', async () => {
  const home = tempHome();
  const first = await spawnWorker({ home, settings: false });
  let second: Awaited<ReturnType<typeof spawnWorkerExpectExit>> | undefined;
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')) as unknown;
    assert.deepEqual(settings, { port: 4000 });
    // HARNESS_WORKER_PORT=0 (set by the helper) wins over the file's 4000: a free port was chosen.
    assert.notEqual(first.port, 4000);
    assert.ok(first.port > 0);
    assert.equal((await request(first.port, 'GET', '/api/health')).status, 200);

    second = await spawnWorkerExpectExit({ home, env: { HARNESS_WORKER_PORT: String(first.port) } });
  } finally {
    await first.stop();
    cleanup(path.dirname(home));
  }
  assert.equal(second.code, 1);
  assert.match(second.stderr, new RegExp(`port ${first.port} is taken`));
  assert.match(second.stderr, /settings\.json/);
});

test('the port in settings.json is used when HARNESS_WORKER_PORT is not set (AC4)', async () => {
  const home = tempHome();
  // Find a free port, release it, and write it as the file's port.
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const freePort = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ port: freePort }));

  const worker = await spawnWorker({ home, env: { HARNESS_WORKER_PORT: null } });
  try {
    assert.equal(worker.port, freePort);
    assert.equal((await request(worker.port, 'GET', '/api/health')).status, 200);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home));
  }
});
