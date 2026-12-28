// The worker proves that it holds the token, without sending it. Every expected value is a literal or worked out here
// from the recipe in worker/README.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { passOf, proofOf } from '../lib/key-proof.js';
import { request, spawnWorker } from './helpers.js';
import { startRig } from './run-helpers.js';

const hmac = (key: string, lines: readonly (string | number)[]): string =>
  createHmac('sha256', key).update(lines.join('\n')).digest('hex');
const hex = () => randomBytes(32).toString('hex');
const HEX = /^[0-9a-f]{64}$/;

interface Health { ok?: boolean; version?: string; session?: string; proof?: string; error?: string }

async function health(port: number, query = ''): Promise<{ status: number; body: Health; text: string }> {
  const reply = await request(port, 'GET', `/api/health${query}`, { token: null });
  return { status: reply.status, body: reply.json as Health, text: reply.text };
}

test("AC1 the same fixed example as the app's", () => {
  const key = 'a1'.repeat(32);
  const session = 'b2'.repeat(32);
  assert.equal(proofOf(key, 4000, session, 'c3'.repeat(32)), 'a5b0263f2daa6dc551337a7522d378f523cdca017674a14608ee8d894a457ae3');
  assert.equal(passOf(key, 4000, session), 'c188f6b5b67d8d36067ed20909fded2a7be08d10d8207f814d206b3de5a73ab6');
});

test('AC1 a challenge is answered with the proof', async () => {
  const rig = await startRig();
  try {
    const { port } = rig.worker;
    const token = fs.readFileSync(path.join(rig.home, 'token'), 'utf8').trim();
    const plain = await health(port);
    assert.deepEqual(Object.keys(plain.body).sort(), ['ok', 'version'], 'without a challenge the answer is as it was');

    const challenge = hex();
    const first = await health(port, `?challenge=${challenge}`);
    assert.equal(first.status, 200);
    assert.equal(typeof first.body.proof, 'string', `a proof in the answer: ${first.text}`);
    assert.match(first.body.session ?? '', HEX);
    const session = first.body.session as string;
    assert.equal(first.body.proof, hmac(token, ['harness-worker-proof', port, session, challenge]));
    assert.equal(first.body.ok, true);
    assert.equal(first.body.version, plain.body.version);
    assert.equal(first.text.includes(token), false, 'the token is not in the answer');
    assert.equal(first.text.includes(hmac(token, ['harness-worker-pass', port, session])), false, 'nor is the pass');

    const other = hex();
    const second = await health(port, `?challenge=${other}`);
    assert.equal(second.body.session, session, 'one session for this run of the worker');
    assert.equal(second.body.proof, hmac(token, ['harness-worker-proof', port, session, other]));

    await rig.worker.stop();
    const again = await rig.again();
    try {
      const after = await health(again.port, `?challenge=${challenge}`);
      assert.match(after.body.session ?? '', HEX);
      assert.notEqual(after.body.session, session, 'a new session at each start');
    } finally {
      await again.stop();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC1 a challenge of any other form is a plain 400, and the worker goes on', async () => {
  const rig = await startRig();
  try {
    const { port } = rig.worker;
    const good = hex();
    const bad: readonly (readonly [string, string])[] = [
      ['empty', '?challenge='],
      ['one too short', `?challenge=${good.slice(1)}`],
      ['one too long', `?challenge=${good}0`],
      ['not hex', `?challenge=${'z'.repeat(64)}`],
      ['a line feed in it', `?challenge=${good.slice(1)}%0A`],
      ['very long', `?challenge=${'a'.repeat(20_000)}`],
      ['given twice', `?challenge=${good}&challenge=${good}`],
      ['given twice, one bad', `?challenge=${good}&challenge=x`],
    ];
    for (const [what, query] of bad) {
      const reply = await health(port, query);
      assert.equal(reply.status, 400, `${what}: ${reply.text}`);
      assert.equal(typeof reply.body.error, 'string', `${what}: a JSON error`);
      assert.equal(reply.body.proof, undefined, `${what}: no proof`);
      assert.equal(reply.text.includes(good), false, `${what}: the challenge is not said back`);
    }
    assert.equal((await health(port, `?challenge=${good}`)).status, 200, 'the worker still answers');
  } finally {
    await rig.dispose();
  }
});

test('AC1 the key of the proof is the text of the token file, without its byte order mark', async () => {
  const rig = await startRig();
  try {
    await rig.worker.stop();
    const planted = 'AB'.repeat(32);
    fs.writeFileSync(path.join(rig.home, 'token'), `\uFEFF${planted}\r\n`);
    const worker = await spawnWorker({ home: rig.home });
    try {
      const challenge = hex();
      const reply = await health(worker.port, `?challenge=${challenge}`);
      assert.equal(reply.body.proof, hmac(planted, ['harness-worker-proof', worker.port, reply.body.session ?? '', challenge]));
    } finally {
      await worker.stop();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC3 no key, pass, session or challenge is in what the worker writes', async () => {
  const rig = await startRig();
  try {
    const { port } = rig.worker;
    const token = fs.readFileSync(path.join(rig.home, 'token'), 'utf8').trim();
    const challenge = hex();
    const reply = await health(port, `?challenge=${challenge}`);
    assert.match(reply.body.session ?? '', HEX, `companion: there is a session to look for: ${reply.text}`);
    const session = reply.body.session as string;
    const pass = hmac(token, ['harness-worker-pass', port, session]);
    assert.equal((await request(port, 'GET', '/api/board', { token: pass })).status, 200, 'the pass is used');
    await request(port, 'GET', '/api/board', { token: `${pass}0` });
    await health(port, `?challenge=${challenge}0`);
    await rig.worker.stop();

    const logs = path.join(rig.home, 'logs');
    const written = [rig.worker.output().stdout, rig.worker.output().stderr,
      ...fs.readdirSync(logs).map((name) => fs.readFileSync(path.join(logs, name), 'utf8'))].join('\n');
    assert.match(written, /worker listening on/, 'companion: the output was captured');
    for (const [what, secret] of [['token', token], ['pass', pass], ['session', session], ['challenge', challenge]] as const) {
      assert.equal(written.includes(secret), false, `the ${what} is written`);
    }
  } finally {
    await rig.dispose();
  }
});
