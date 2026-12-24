// The page's one-off questions to the worker. The event stream is stream.ts; nothing else calls fetch.
import { checkAddress } from './address.js';
import type { Result, WorkerClient } from './types.js';

async function ask(url: string): Promise<Result> {
  const response = await fetch(url);
  const { status } = response;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, status, message: `the worker's answer is not JSON (status ${status})` };
  }
  if (response.ok) return { ok: true, data: body };
  const said = (body as { error?: unknown } | null)?.error;
  return { ok: false, status, message: typeof said === 'string' ? said : `status ${status}` };
}

async function getJson(url: string): Promise<Result> {
  try {
    return await ask(url);
  } catch (error) {
    return { ok: false, status: 0, message: `the worker did not answer: ${(error as Error).message}` };
  }
}

export function createWorkerClient(address: string): WorkerClient {
  const worker = checkAddress(address);
  return { getJson: (path) => getJson(`${worker}${path}`) };
}
