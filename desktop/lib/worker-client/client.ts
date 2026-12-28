// The page's one-off questions to the worker, and what a button sends it. The event stream is stream.ts; nothing else calls fetch.
import { checkAddress } from './address.js';
import type { Result, WorkerClient } from './types.js';

// A request with no answer by then has failed, so that what waits for it is asked again.
const ANSWER_LIMIT_MS = 15_000;

type Method = 'GET' | 'POST';

async function ask(url: string, method: Method, signal: AbortSignal): Promise<Result> {
  // A POST has no body and so no content type: the worker answers no question a browser would ask first.
  const response = await fetch(url, { method, signal });
  const { status } = response;
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, status, message: `the worker's answer is not JSON (status ${status})` };
  }
  if (response.ok) return { ok: true, data: body };
  const said = (body as { error?: unknown } | null)?.error;
  return { ok: false, status, message: typeof said === 'string' ? said : `status ${status}` };
}

// Asked once: nothing here asks again by itself.
async function send(url: string, method: Method, limitMs: number): Promise<Result> {
  const signal = AbortSignal.timeout(limitMs);
  try {
    return await ask(url, method, signal);
  } catch (error) {
    return { ok: false, status: 0, message: `the worker did not answer: ${(error as Error).message}` };
  }
}

// `limitMs`: only a test shortens it.
export function createWorkerClient(address: string, limitMs: number = ANSWER_LIMIT_MS): WorkerClient {
  const worker = checkAddress(address);
  return {
    getJson: (path) => send(`${worker}${path}`, 'GET', limitMs),
    post: (path) => send(`${worker}${path}`, 'POST', limitMs),
  };
}
