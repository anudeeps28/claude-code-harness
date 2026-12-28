// A test's own side of the worker's proof, worked out from the recipe in worker/README.md and from nothing of the
// app, for the stand-ins that must prove themselves.
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';

export const KEY = 'a1'.repeat(32);

const hmac = (key: string, lines: readonly (string | number)[]): string =>
  createHmac('sha256', key).update(lines.join('\n')).digest('hex');

export const proofFor = (key: string, port: number, session: string, challenge: string): string =>
  hmac(key, ['harness-worker-proof', port, session, challenge]);

export const passFor = (key: string, port: number, session: string): string =>
  hmac(key, ['harness-worker-pass', port, session]);

export const newSession = (): string => randomBytes(32).toString('hex');

export const pathOf = (url: string | undefined): string => new URL(url ?? '/', 'http://127.0.0.1').pathname;

export const challengeOf = (url: string | undefined): string | null =>
  new URL(url ?? '/', 'http://127.0.0.1').searchParams.get('challenge');

// The key of a home a test made: written when the home has none.
export function writeKey(home: string, key = KEY): string {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'token');
  if (!fs.existsSync(file)) fs.writeFileSync(file, key);
  return fs.readFileSync(file, 'utf8').trim();
}

// What a worker with this key answers on /api/health. The proof names the port the request came in on.
export function healthBody(request: IncomingMessage, key: string, session: string): string {
  const plain = { ok: true, version: '0.1.0' };
  const challenge = challengeOf(request.url);
  if (challenge === null) return JSON.stringify(plain);
  return JSON.stringify({ ...plain, session, proof: proofFor(key, request.socket.localPort!, session, challenge) });
}
