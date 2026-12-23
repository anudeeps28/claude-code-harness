// The worker's port: HARNESS_WORKER_PORT, then `port` in <HARNESS_HOME>/settings.json, then 4000.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

type Environment = Readonly<Record<string, string | undefined>>;

async function settingsPort(env: Environment, userHome: string): Promise<unknown> {
  const home = env['HARNESS_HOME'] || path.join(userHome, '.harness');
  const file = path.join(home, 'settings.json');
  try {
    return (JSON.parse(await readFile(file, 'utf8')) as { port?: unknown } | null)?.port;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`cannot read the worker's port from ${file}: ${(error as Error).message}`);
  }
}

export async function workerPort(env: Environment, userHome: string): Promise<number> {
  const given = env['HARNESS_WORKER_PORT'] || (await settingsPort(env, userHome)) || 4000;
  const port = Number(given);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${String(given)} is not a worker port`);
  return port;
}
