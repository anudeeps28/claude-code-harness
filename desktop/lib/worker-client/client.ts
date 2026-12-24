// The page's one-off questions to the worker. The event stream is stream.ts; nothing else calls fetch.
import { checkAddress } from './address.js';
import type { Result, WorkerClient } from './types.js';

// A request with no answer by then has failed, so that what waits for it is asked again.
const ANSWER_LIMIT_MS = 15_000;

async function ask(url: string, signal: AbortSignal): Promise<Result> {
  const response = await fetch(url, { signal });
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

async function getJson(url: string): Promise<Result> {
  const signal = AbortSignal.timeout(ANSWER_LIMIT_MS);
  try {
    return await ask(url, signal);
  } catch (error) {
    return { ok: false, status: 0, message: `the worker did not answer: ${(error as Error).message}` };
  }
}

export function createWorkerClient(address: string): WorkerClient {
  const worker = checkAddress(address);
  return { getJson: (path) => getJson(`${worker}${path}`) };
}
