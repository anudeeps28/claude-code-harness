import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, readProjectsFile, request, spawnWorker, workerDir } from './helpers.js';
import { openEvents } from './sse.js';
import { runProject, startRig } from './run-helpers.js';

interface Route {
  readonly method: string;
  readonly path: string;
}

// Read from the README's Inputs line, so a route added later cannot be missed. A short `.../<action>` there is the
// route before it with that last part.
function documentedRoutes(): readonly Route[] {
  const readme = fs.readFileSync(path.join(workerDir, 'README.md'), 'utf8');
  const inputs = readme.split(/\r?\n/).find((line) => line.startsWith('**Inputs:**')) ?? '';
  const named = [...inputs.matchAll(/`(?:(GET|POST|PUT|PATCH|DELETE) (\/api\/[^`\s]*)|\.\.\.\/([a-z]+))`/g)];
  return named.reduce<readonly Route[]>((routes, [, method, full, action]) => {
    if (action === undefined) return [...routes, { method: method as string, path: full as string }];
    const before = routes[routes.length - 1] as Route;
    return [...routes, { method: before.method, path: before.path.replace(/[^/]+$/, action) }];
  }, []);
}

test('AC7 401 without the token or with a wrong one on every README route but health, and nothing is done', async () => {
  const routes = documentedRoutes();
  const names = routes.map((r) => `${r.method} ${r.path}`);
  for (const expected of ['GET /api/health', 'DELETE /api/projects/<id>', 'GET /api/features/<project>/<fid>/stream', 'POST /api/features/<project>/<fid>/start',
    ...['pause', 'stop', 'park', 'resume', 'plan', 'revise', 'approve'].map((action) => `POST /api/features/<project>/<fid>/${action}`)]) {
    assert.ok(names.includes(expected), `the README's Inputs line lists ${expected}; read: ${names.join(', ')}`);
  }
  const rig = await startRig();
  const added = runProject('added');
  try {
    const { port } = rig.worker;
    const projectsBefore = readProjectsFile(rig.home);
    const wrong = '0'.repeat(64);
    for (const route of routes) {
      if (route.path === '/api/health') continue;
      const url = route.path.replace('<id>', 'proj').replace('<project>', 'proj').replace('<fid>', 'F1');
      const body = route.method === 'POST' && route.path === '/api/projects' ? JSON.stringify({ path: added }) : undefined;
      for (const [label, token] of [['no token', null], ['a wrong token', wrong]] as const) {
        const reply = await request(port, route.method, url, { token, ...(body === undefined ? {} : { body }) });
        assert.equal(reply.status, 401, `${route.method} ${url} with ${label}: ${reply.text}`);
        assert.equal(typeof (reply.json as { error?: unknown } | null)?.error, 'string', `${route.method} ${url}: a JSON error`);
      }
    }
    assert.equal(readProjectsFile(rig.home), projectsBefore, 'no refused request changed the project list');
    assert.equal(rig.stub.runs().length, 0, 'no refused request started a program');

    assert.equal((await request(port, 'GET', '/api/health', { token: null })).status, 200, 'health needs no token');

    // The right token: every route is let through (DELETE last, so the others still find their project).
    const ordered = [...routes].sort((a, b) => Number(a.method === 'DELETE') - Number(b.method === 'DELETE'));
    for (const route of ordered) {
      const url = route.path.replace('<id>', 'proj').replace('<project>', 'proj').replace('<fid>', 'F1');
      // The two streams never end; their status is read and the connection closed.
      if (route.path === '/api/events' || route.path.endsWith('/stream')) {
        const client = await openEvents(port, url);
        client.close();
        assert.notEqual(client.status, 401, `${route.method} ${url} with the token`);
        continue;
      }
      const body = route.method === 'POST' && route.path === '/api/projects' ? JSON.stringify({ path: added }) : undefined;
      const reply = await request(port, route.method, url, body === undefined ? {} : { body });
      assert.notEqual(reply.status, 401, `${route.method} ${url} with the token: ${reply.text}`);
    }
  } finally {
    await rig.dispose();
    cleanup(path.dirname(added));
  }
});

// What a client works out for itself from worker/README.md: the pass of one run, on one port.
const hmac = (key: string, lines: readonly (string | number)[]): string =>
  createHmac('sha256', key).update(lines.join('\n')).digest('hex');

async function sessionOf(port: number): Promise<{ session: string; proof: string }> {
  const challenge = randomBytes(32).toString('hex');
  const reply = await request(port, 'GET', `/api/health?challenge=${challenge}`, { token: null });
  const body = reply.json as { session?: string; proof?: string };
  return { session: body.session ?? '', proof: body.proof ?? '' };
}

const concrete = (route: Route) => route.path.replace('<id>', 'proj').replace('<project>', 'proj').replace('<fid>', 'F1');

async function statusOf(port: number, route: Route, token: string | null, added: string): Promise<number> {
  const url = concrete(route);
  // The two streams never end; their status is read and the connection closed.
  if (route.path === '/api/events' || route.path.endsWith('/stream')) {
    const client = await openEvents(port, url, token);
    client.close();
    return client.status;
  }
  const body = route.method === 'POST' && route.path === '/api/projects' ? JSON.stringify({ path: added }) : undefined;
  return (await request(port, route.method, url, { token, ...(body === undefined ? {} : { body }) })).status;
}

test("AC7 the token or this run's pass, and nothing else", async () => {
  const routes = documentedRoutes().filter((route) => route.path !== '/api/health')
    // DELETE last, so the others still find their project.
    .sort((a, b) => Number(a.method === 'DELETE') - Number(b.method === 'DELETE'));
  assert.ok(routes.length >= 20, `companion: the routes were read: ${routes.length}`);
  const rig = await startRig();
  const second = await startRig();
  const added = runProject('added');
  try {
    const token = fs.readFileSync(path.join(rig.home, 'token'), 'utf8').trim();
    // The second worker holds the same token, so only the run and the port set their passes apart.
    await second.worker.stop();
    fs.writeFileSync(path.join(second.home, 'token'), token);
    const other = await spawnWorker({ home: second.home, env: { HOME: second.userHome, USERPROFILE: second.userHome } });
    const earlier = await sessionOf(rig.worker.port);
    await rig.worker.stop();
    // The same port again: only the session tells the two runs apart.
    const worker = await spawnWorker({
      home: rig.home, env: { HARNESS_WORKER_PORT: String(rig.worker.port), HOME: rig.userHome, USERPROFILE: rig.userHome },
    });
    try {
      const { port } = worker;
      const now = await sessionOf(port);
      const theirs = await sessionOf(other.port);
      const pass = hmac(token, ['harness-worker-pass', port, now.session]);
      const refused: readonly (readonly [string, string | null])[] = [
        ['nothing', null],
        ['a pass of an earlier run', hmac(token, ['harness-worker-pass', port, earlier.session])],
        ['a pass of another worker', hmac(token, ['harness-worker-pass', other.port, theirs.session])],
        ['this session for another port', hmac(token, ['harness-worker-pass', other.port, now.session])],
        ['a proof used as a pass', now.proof === '' ? hmac(token, ['harness-worker-proof', port, now.session, 'c3'.repeat(32)]) : now.proof],
        ['a pass too long', `${pass}0`],
      ];
      const projectsBefore = readProjectsFile(rig.home);
      const table: string[] = [];
      for (const route of routes) {
        for (const [what, value] of refused) {
          const status = await statusOf(port, route, value, added);
          table.push(`${status} ${what}: ${route.method} ${concrete(route)}`);
          assert.equal(status, 401, `${route.method} ${concrete(route)} with ${what}`);
        }
      }
      assert.equal(readProjectsFile(rig.home), projectsBefore, 'no refused request changed the project list');
      assert.equal(rig.stub.runs().length, 0, 'no refused request started a program');

      const accepted: string[] = [];
      for (const [what, value] of [['the pass', pass], ['the token', token]] as const) {
        // Each credential meets the same project list, which the routes themselves change.
        fs.writeFileSync(path.join(rig.home, 'projects.json'), projectsBefore as string);
        for (const route of routes) {
          const status = await statusOf(port, route, value, added);
          accepted.push(`${status} ${what}: ${route.method} ${concrete(route)}`);
        }
      }
      console.log([...table, ...accepted].join('\n'));
      assert.deepEqual(accepted.filter((line) => line.startsWith('401')), [], 'the pass and the token are let in on every route');
    } finally {
      await worker.stop();
      await other.stop();
    }
  } finally {
    await rig.dispose();
    await second.dispose();
    cleanup(path.dirname(added));
  }
});

test('AC7 the token file holds 32 random bytes, has mode 0600 and is created once', async () => {
  const rig = await startRig();
  const other = await startRig();
  try {
    const file = path.join(rig.home, 'token');
    assert.ok(fs.existsSync(file), 'the worker writes <home>/token');
    const first = fs.readFileSync(file, 'utf8');
    assert.match(first.trim(), /^[0-9a-f]{64}$/i);
    assert.notEqual(fs.readFileSync(path.join(other.home, 'token'), 'utf8'), first, 'two homes get two tokens');
    // Not on Windows: it has no mode bits, and Node reports 0666 or 0444 whatever was asked for.
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    await rig.worker.stop();
    const second = await rig.again();
    try {
      assert.equal(fs.readFileSync(file, 'utf8'), first, 'a restart keeps the token');
    } finally {
      await second.stop();
    }
  } finally {
    await rig.dispose();
    await other.dispose();
  }
});

test('AC7 a token already in the home is used, not replaced', async () => {
  const rig = await startRig();
  try {
    await rig.worker.stop();
    const file = path.join(rig.home, 'token');
    const planted = 'ab'.repeat(32);
    fs.writeFileSync(file, planted, { mode: 0o600 });
    const worker = await spawnWorker({ home: rig.home });
    try {
      assert.equal(fs.readFileSync(file, 'utf8'), planted);
      assert.equal((await request(worker.port, 'GET', '/api/projects', { token: planted })).status, 200);
      assert.equal((await request(worker.port, 'GET', '/api/projects', { token: 'cd'.repeat(32) })).status, 401);
    } finally {
      await worker.stop();
    }
  } finally {
    await rig.dispose();
  }
});

// Skipped on Windows: it has no mode bits to tighten, and lib/token.ts leaves the file as it is there.
test('a token file that others could read is tightened to 0600', { skip: process.platform === 'win32' }, async () => {
  const rig = await startRig();
  try {
    await rig.worker.stop();
    const file = path.join(rig.home, 'token');
    fs.writeFileSync(file, 'ab'.repeat(32));
    fs.chmodSync(file, 0o644);
    const worker = await rig.again();
    await worker.stop();
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    await rig.dispose();
  }
});

test('the token never appears in what the worker writes to stdout or stderr', async () => {
  const rig = await startRig();
  try {
    const { port } = rig.worker;
    const token = fs.readFileSync(path.join(rig.home, 'token'), 'utf8').trim();
    await rig.started('proj', 'F1');
    await request(port, 'GET', '/api/board');
    await request(port, 'GET', '/api/board', { token: `${token}0` });
    await request(port, 'POST', '/api/projects', { body: '{ not json' });
    await request(port, 'GET', '/api/features/proj/%');
    await rig.worker.stop();
    const { stdout, stderr } = rig.worker.output();
    assert.match(stdout, /worker listening on/, 'companion: the output was captured');
    assert.equal(`${stdout}${stderr}`.includes(token), false);
  } finally {
    await rig.dispose();
  }
});
