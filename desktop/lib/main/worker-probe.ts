// Asks what is at the worker's port: GET /api/health, as the app's page would.
import http from 'node:http';
import { APP_ORIGIN } from './app-origin.js';

export type Probe = 'usable' | 'not-proven' | 'too-old' | 'other-program' | 'silent' | 'none';

export const PROBE_LIMIT_MS = 2_000;
// Windows takes about 2 s to refuse a closed port, so a connection not yet made is given this long.
const CONNECT_LIMIT_MS = 5_000;
const BODY_LIMIT = 64 * 1024;
// What a worker from before the app answers to the app's origin.
const OLD_REFUSAL = 'Origin is not a loopback address of this worker';
// Errors of a connection that was not made and not refused, which say nothing about what is there.
const NO_CONNECTION: readonly string[] = ['ETIMEDOUT', 'EADDRNOTAVAIL', 'ENETUNREACH'];

// What the body of a health answer may hold; nothing of it is taken on trust.
export interface HealthReply {
  readonly ok?: unknown;
  readonly version?: unknown;
  readonly error?: unknown;
  readonly session?: unknown;
  readonly proof?: unknown;
}

export interface HealthAnswer { readonly probe: Probe; readonly reply: HealthReply }

function parsed(body: string): HealthReply {
  try {
    return (JSON.parse(body) as object | null) ?? {};
  } catch {
    return {};
  }
}

function judge(status: number | undefined, allowed: string | undefined, reply: HealthReply): Probe {
  if (status === 403 && reply.error === OLD_REFUSAL) return 'too-old';
  if (status !== 200 || reply.ok !== true || typeof reply.version !== 'string') return 'other-program';
  return allowed === APP_ORIGIN ? 'usable' : 'too-old';
}

function read(response: http.IncomingMessage, done: (probe: Probe, reply?: HealthReply) => void): void {
  let body = '';
  response.setEncoding('utf8');
  response.on('data', (chunk: string) => {
    body += chunk;
    if (body.length > BODY_LIMIT) done('other-program');
  });
  response.on('end', () => {
    const reply = parsed(body);
    done(judge(response.statusCode, response.headers['access-control-allow-origin'], reply), reply);
  });
  response.on('error', () => done('other-program'));
}

// Only a refused connection means that nothing is there.
function failure(code = ''): Probe {
  if (code === 'ECONNREFUSED') return 'none';
  return NO_CONNECTION.includes(code) ? 'silent' : 'other-program';
}

// `usable` here says only that it answers like a worker that lets the app in; worker-proof.ts asks it to prove itself.
export function askHealth(port: number, path: string, limitMs: number): Promise<HealthAnswer> {
  return new Promise((resolve) => {
    let connected = false;
    const request = http.get(
      { host: '127.0.0.1', port, path, headers: { Origin: APP_ORIGIN }, agent: false },
      (response) => read(response, done),
    );
    let timer = setTimeout(() => {
      if (connected || limitMs >= CONNECT_LIMIT_MS) done('silent');
      else timer = setTimeout(() => done('silent'), CONNECT_LIMIT_MS - limitMs);
    }, limitMs);
    const done = (probe: Probe, reply: HealthReply = {}) => {
      clearTimeout(timer);
      resolve({ probe, reply });
      request.destroy();
    };
    request.on('socket', (socket) => socket.once('connect', () => { connected = true; }));
    request.on('error', (error: NodeJS.ErrnoException) => done(failure(error.code)));
  });
}
