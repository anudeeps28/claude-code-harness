// @vitest-environment node
// The app's side of the worker's proof. Every program here is a real server on a free port, and every expected value
// is a literal or worked out by the test from the recipe in worker/README.md.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { createWorkerProof, passOf, proofOf } from '../../lib/main/worker-proof.js';
import { challengeOf, KEY, newSession, passFor, pathOf, proofFor } from './support/prover.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface Asked { readonly path: string; readonly challenge: string | null; readonly authorization: string | undefined }

// What a program answers for its health; `port` is its own.
type Answer = (challenge: string, port: number) => Record<string, unknown>;

async function program(answer: Answer, onPort = 0) {
  const asked: Asked[] = [];
  const server = http.createServer((req, res) => {
    const challenge = challengeOf(req.url);
    asked.push({ path: pathOf(req.url), challenge, authorization: req.headers.authorization });
    const more = challenge === null ? {} : answer(challenge, req.socket.localPort!);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness' })
      .end(JSON.stringify({ ok: true, version: '0.1.0', ...more }));
  });
  await new Promise<void>((done) => server.listen(onPort, '127.0.0.1', done));
  const close = async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  closers.push(close);
  const { port } = server.address() as AddressInfo;
  return { port, address: `http://127.0.0.1:${port}`, asked, close };
}

const worker = (session = newSession(), key = KEY, onPort = 0) =>
  program((challenge, port) => ({ session, proof: proofFor(key, port, session, challenge) }), onPort);

const onlyQuestions = (asked: readonly Asked[]) => {
  for (const request of asked) {
    expect(request).toEqual({ path: '/api/health', challenge: expect.stringMatching(/^[0-9a-f]{64}$/), authorization: undefined });
  }
};

test("AC1 the same fixed example as the worker's", () => {
  const session = 'b2'.repeat(32);
  expect(proofOf(KEY, 4000, session, 'c3'.repeat(32)))
    .toBe('a5b0263f2daa6dc551337a7522d378f523cdca017674a14608ee8d894a457ae3');
  expect(passOf(KEY, 4000, session)).toBe('c188f6b5b67d8d36067ed20909fded2a7be08d10d8207f814d206b3de5a73ab6');
});

test('AC1 each look at the port asks a new question, and a worker that holds the key is usable', async () => {
  const genuine = await worker();
  const proof = createWorkerProof(() => KEY);
  for (let look = 0; look < 3; look += 1) expect(await proof.probe(genuine.port)).toBe('usable');
  expect(genuine.asked).toHaveLength(3);
  onlyQuestions(genuine.asked);
  expect(new Set(genuine.asked.map((request) => request.challenge)).size, 'three different challenges').toBe(3);
});

const SESSION = 'b2'.repeat(32);
const OVERHEARD = 'c3'.repeat(32);

const REFUSED: readonly (readonly [string, Answer])[] = [
  ['no proof, as an older worker', () => ({})],
  ['a made-up proof', () => ({ session: SESSION, proof: '0f'.repeat(32) })],
  ['a proof of an earlier challenge', (_challenge, port) => ({ session: SESSION, proof: proofFor(KEY, port, SESSION, OVERHEARD) })],
  ['the challenge sent back', (challenge) => ({ session: SESSION, proof: challenge })],
  ['a proof made with another key', (challenge, port) => ({ session: SESSION, proof: proofFor('d4'.repeat(32), port, SESSION, challenge) })],
  ['the proof of another port', (challenge, port) => ({ session: SESSION, proof: proofFor(KEY, port + 1, SESSION, challenge) })],
  ['the pass in the place of the proof', (_challenge, port) => ({ session: SESSION, proof: passFor(KEY, port, SESSION) })],
  ['a proof that is too short', (challenge, port) => ({ session: SESSION, proof: proofFor(KEY, port, SESSION, challenge).slice(2) })],
  ['a proof that is too long', (challenge, port) => ({ session: SESSION, proof: `${proofFor(KEY, port, SESSION, challenge)}00` })],
  ['a proof that is a number', () => ({ session: SESSION, proof: 7 })],
  ['a proof that is a list', (challenge, port) => ({ session: SESSION, proof: [proofFor(KEY, port, SESSION, challenge)] })],
  ['64 characters that are not 64 bytes', () => ({ session: SESSION, proof: '\u00e9'.repeat(64) })],
  ['no session', (challenge, port) => ({ proof: proofFor(KEY, port, SESSION, challenge) })],
  ['a session that is a number', (challenge) => ({ session: 7, proof: challenge })],
];

test('AC2 no, a made-up, an old and a sent-back proof are refused', async () => {
  const proof = createWorkerProof(() => KEY);
  const found: (readonly [string, string])[] = [];
  const others: (readonly [string, Awaited<ReturnType<typeof program>>])[] = [];
  for (const [what, answer] of REFUSED) {
    const other = await program(answer);
    others.push([what, other]);
    found.push([what, await proof.probe(other.port)]);
  }
  expect(found).toEqual(REFUSED.map(([what]) => [what, 'not-proven']));
  for (const [what, other] of others) {
    expect(await proof.passFor(other.address), `${what}: no pass`).toBeNull();
    expect(other.asked.length, `${what}: it was asked`).toBeGreaterThanOrEqual(2);
    onlyQuestions(other.asked);
  }
});

test('AC2 without a key nothing on the port is proven, and no pass is made', async () => {
  const genuine = await worker();
  const proof = createWorkerProof(() => null);
  expect(await proof.probe(genuine.port)).toBe('not-proven');
  expect(await proof.passFor(genuine.address)).toBeNull();
  expect(genuine.asked.every((request) => request.authorization === undefined)).toBe(true);
});

test('AC3 many waiting requests share one proof', async () => {
  const session = newSession();
  const genuine = await worker(session);
  const proof = createWorkerProof(() => KEY);
  const passes = await Promise.all(Array.from({ length: 20 }, () => proof.passFor(genuine.address)));
  expect(passes).toEqual(Array<string>(20).fill(passFor(KEY, genuine.port, session)));
  expect(genuine.asked, 'one question for all of them').toHaveLength(1);
  expect(await proof.passFor(genuine.address), 'and the pass is held').toBe(passes[0]);
  expect(genuine.asked).toHaveLength(1);
  onlyQuestions(genuine.asked);
});

test('AC8 a dropped pass is asked for again, from whatever then holds the port', async () => {
  const first = newSession();
  const genuine = await worker(first);
  const proof = createWorkerProof(() => KEY);
  expect(await proof.passFor(genuine.address)).toBe(passFor(KEY, genuine.port, first));

  await genuine.close();
  const other = await program(() => ({}), genuine.port);
  proof.drop();
  expect(await proof.passFor(other.address), 'no old pass for another program').toBeNull();
  onlyQuestions(other.asked);
  expect(other.asked).toHaveLength(1);

  await other.close();
  const second = newSession();
  await worker(second, KEY, genuine.port);
  expect(await proof.passFor(genuine.address), 'a refusal is not remembered').toBe(passFor(KEY, genuine.port, second));
});

test('AC8 one health check that is not answered in time does not drop the pass', async () => {
  const session = newSession();
  let busy = false;
  let asked = 0;
  const server = http.createServer((req, res) => {
    asked += 1;
    if (busy) return;
    const proof = proofFor(KEY, req.socket.localPort!, session, challengeOf(req.url)!);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness' })
      .end(JSON.stringify({ ok: true, version: '0.1.0', session, proof }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const { port } = server.address() as AddressInfo;
  const proof = createWorkerProof(() => KEY);
  const pass = passFor(KEY, port, session);
  expect(await proof.passFor(`http://127.0.0.1:${port}`)).toBe(pass);

  busy = true;
  expect(await proof.probe(port, 200)).toBe('silent');
  expect(await proof.passFor(`http://127.0.0.1:${port}`), 'a press made meanwhile still goes').toBe(pass);
  expect(asked, 'and nothing more was asked').toBe(2);
}, 15_000);

test('AC6 the pass of one address is not given for another', async () => {
  const genuine = await worker();
  const other = await program(() => ({}));
  const proof = createWorkerProof(() => KEY);
  expect(await proof.passFor(genuine.address)).not.toBeNull();
  expect(await proof.passFor(other.address)).toBeNull();
});
