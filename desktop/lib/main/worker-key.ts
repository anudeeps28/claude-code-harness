// The worker's access key, <HARNESS_HOME>/token: read here, and sent with requests to the worker's own address only.
// The page never holds it, and it is written nowhere.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isWorkerRequest } from './requests.js';

type Environment = Readonly<Record<string, string | undefined>>;
type Headers = Readonly<Record<string, string>>;

const KEY = /^[0-9a-f]{64}$/;

export const keyFile = (env: Environment, userHome: string): string =>
  path.join(env['HARNESS_HOME'] || path.join(userHome, '.harness'), 'token');

// Read for every request: the worker makes the file when it first starts, which may be after the app has.
// Without a key the worker answers 401, which the page shows.
export function readKey(file: string): string | null {
  try {
    const key = readFileSync(file, 'utf8').trim();
    return KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

export const keyHeader = (key: string | null): Headers => (key === null ? {} : { Authorization: `Bearer ${key}` });

export function withKey(url: string, workerAddress: string | null, headers: Headers, key: () => string | null): Headers {
  if (!isWorkerRequest(url, workerAddress)) return headers;
  const others = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'authorization');
  return { ...Object.fromEntries(others), ...keyHeader(key()) };
}
