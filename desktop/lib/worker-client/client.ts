// The only code of the page that calls fetch.
import type { Result, WorkerClient } from './types.js';

const ADDRESS = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
const HIGHEST_PORT = 65535;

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
  const port = Number(ADDRESS.exec(address)?.[1]);
  if (!(port <= HIGHEST_PORT)) throw new Error(`not an address of the worker: ${address}`);
  return { getJson: (path) => getJson(`${address}${path}`) };
}
