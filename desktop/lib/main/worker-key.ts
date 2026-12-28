// The worker's access key, <HARNESS_HOME>/token, read here and never sent: it proves the worker and makes the pass
// that is sent in its place (worker-proof.ts). The page holds neither, and neither is written anywhere.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { harnessHome } from './harness-home.js';
import { isWorkerRequest } from './requests.js';

type Environment = Readonly<Record<string, string | undefined>>;
type Headers = Readonly<Record<string, string>>;

const KEY = /^[0-9a-f]{64}$/i;

export const keyFile = (env: Environment, userHome: string): string => path.join(harnessHome(env, userHome), 'token');

// Read for every proof, as the worker reads it: it makes the file when it first starts, which may be after the app
// has. Without a key nothing is proven.
export function readKey(file: string): string | null {
  try {
    const key = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
    return KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

export const passHeader = (pass: string | null): Headers => (pass === null ? {} : { Authorization: `Bearer ${pass}` });

export function withPass(url: string, workerAddress: string | null, headers: Headers, pass: () => string | null): Headers {
  if (!isWorkerRequest(url, workerAddress)) return headers;
  const others = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'authorization');
  return { ...Object.fromEntries(others), ...passHeader(pass()) };
}
