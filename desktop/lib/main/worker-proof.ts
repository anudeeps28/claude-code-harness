// The worker proves that it holds the access key before the app trusts it. The key is never sent: the app asks a
// random question, checks the answer with its own copy of the key, and makes a pass that works only until that
// worker ends (worker/README.md's Interface).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { askHealth, type HealthReply, type Probe, PROBE_LIMIT_MS } from './worker-probe.js';

export interface WorkerProof {
  // What is at the port, asked with a challenge.
  readonly probe: (port: number, limitMs?: number) => Promise<Probe>;
  // The pass of the proven worker at this address, asked for when none is held; null without a proof.
  readonly passFor: (address: string) => Promise<string | null>;
  // Forgets the held pass. Given one, only when that is still the one held.
  readonly drop: (pass?: string) => void;
}

// As long as the page waits for an answer of its own: a busy worker still gets its requests through.
const PASS_LIMIT_MS = 5_000;
const SESSION = /^[0-9a-f]{64}$/;

const hmac = (key: string, lines: readonly (string | number)[]): string =>
  createHmac('sha256', key).update(lines.join('\n')).digest('hex');

export const proofOf = (key: string, port: number, session: string, challenge: string): string =>
  hmac(key, ['harness-worker-proof', port, session, challenge]);

export const passOf = (key: string, port: number, session: string): string =>
  hmac(key, ['harness-worker-pass', port, session]);

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

interface Proven { readonly key: string; readonly pass: string }

// The first of the keys that the answer proves, with its pass. `port` is the one the app dialled, so that a proof
// passed on from a worker on another port does not fit.
function proven(keys: readonly string[], port: number, reply: HealthReply, challenge: string): Proven | null {
  const { session, proof } = reply;
  if (typeof session !== 'string' || !SESSION.test(session) || typeof proof !== 'string') return null;
  const given = digest(proof);
  const key = keys.find((one) => timingSafeEqual(given, digest(proofOf(one, port, session, challenge))));
  return key === undefined ? null : { key, pass: passOf(key, port, session) };
}

const portOf = (address: string): number => Number(new URL(address).port || 80);

interface Answer { readonly probe: Probe; readonly pass: string | null }

export function createWorkerProof(key: () => string | null): WorkerProof {
  let held: { readonly port: number; readonly pass: string } | null = null;
  // The key that last proved the worker on its port: a worker that runs keeps it when the file changes.
  let worked: { readonly port: number; readonly key: string } | null = null;
  // Answers can come back out of order; an older one never replaces what a newer one said.
  let asked = 0;
  let heard = 0;
  // One question for all the requests that wait for the same port.
  const waiting = new Map<number, Promise<string | null>>();

  const keysFor = (port: number): string[] =>
    [key(), worked?.port === port ? worked.key : null].filter((one): one is string => one !== null);

  const ask = async (port: number, limitMs: number): Promise<Answer> => {
    const order = (asked += 1);
    const challenge = randomBytes(32).toString('hex');
    const { probe, reply } = await askHealth(port, `/api/health?challenge=${challenge}`, limitMs);
    // Whether the page's origin is let in ('too-old' when not) says nothing to the requests made outside the page.
    const found = probe === 'usable' || probe === 'too-old' ? proven(keysFor(port), port, reply, challenge) : null;
    if (order > heard) {
      heard = order;
      if (found) {
        held = { port, pass: found.pass };
        worked = { port, key: found.key };
      // No answer in time says nothing about the worker: a busy one keeps its pass.
      } else if (held?.port === port && probe !== 'silent') held = null;
    }
    return { probe: probe === 'usable' && !found ? 'not-proven' : probe, pass: found?.pass ?? null };
  };

  const askOnce = (port: number): Promise<string | null> => {
    const under = waiting.get(port);
    if (under) return under;
    const started = ask(port, PASS_LIMIT_MS).then(({ pass }) => pass).finally(() => waiting.delete(port));
    waiting.set(port, started);
    return started;
  };

  return {
    probe: async (port, limitMs = PROBE_LIMIT_MS) => (await ask(port, limitMs)).probe,
    passFor: (address) => {
      const port = portOf(address);
      return held?.port === port ? Promise.resolve(held.pass) : askOnce(port);
    },
    drop: (pass) => {
      if (pass === undefined || held?.pass === pass) held = null;
    },
  };
}
