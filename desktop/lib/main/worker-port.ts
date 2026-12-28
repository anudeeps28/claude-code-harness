// The worker's port: HARNESS_WORKER_PORT, then `port` in <HARNESS_HOME>/settings.json, then 4000.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { harnessHome } from './harness-home.js';

type Environment = Readonly<Record<string, string | undefined>>;

const DEFAULT_PORT = 4000;
const HIGHEST_PORT = 65535;

const settingsFile = (env: Environment, userHome: string): string => path.join(harnessHome(env, userHome), 'settings.json');

async function settingsPort(file: string): Promise<unknown> {
  try {
    // A settings file saved on Windows may start with a byte order mark, which the worker accepts.
    const text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    return (JSON.parse(text) as { port?: unknown } | null)?.port;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`cannot read the worker's port from ${file}: ${(error as Error).message}`);
  }
}

const isPort = (port: number): boolean => Number.isInteger(port) && port >= 0 && port <= HIGHEST_PORT;

// HARNESS_WORKER_PORT is not a port. Any other error is about the settings file.
export class PortVariableError extends Error {}

// The port for the app, which can start a worker: 0 means a free one.
export async function appWorkerPort(env: Environment, userHome: string): Promise<number> {
  const fromEnv = env['HARNESS_WORKER_PORT'];
  const file = settingsFile(env, userHome);
  const given = fromEnv || (await settingsPort(file));
  if (given === undefined) return DEFAULT_PORT;
  const digits = typeof given === 'number' || (typeof given === 'string' && /^\d+$/.test(given));
  const port = digits ? Number(given) : Number.NaN;
  if (isPort(port)) return port;
  const problem = `${String(given)} is not a worker port`;
  if (fromEnv) throw new PortVariableError(problem);
  throw new Error(`${problem} ("port" in ${file})`);
}

// The port for the screenshot command, which starts no worker: there is none to find on 0.
export async function workerPort(env: Environment, userHome: string): Promise<number> {
  const port = await appWorkerPort(env, userHome);
  if (port === 0) throw new Error('0 is not a worker port');
  return port;
}
