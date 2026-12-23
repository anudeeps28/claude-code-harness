// The worker's environment. A Mac app opened from Finder gets a short PATH, so there PATH comes from the
// login shell. One of the two files that start a program.
import { spawn } from 'node:child_process';

export interface WorkerEnvOptions {
  readonly platform: NodeJS.Platform;
  readonly fromTerminal: boolean;
  readonly shellTimeoutMs?: number;
}

type Environment = Readonly<Record<string, string | undefined>>;

const SHELL_TIMEOUT_MS = 5_000;
const DEFAULT_SHELL = '/bin/zsh';
// Marks where the answer starts, after whatever the profile printed.
const MARK = '__HARNESS_ENV__';
const OUTPUT_LIMIT = 1024 * 1024;
// How long the output is read after the shell has ended: a program its profile left can hold it open.
const DRAIN_MS = 500;

function pathIn(output: string): string | undefined {
  const answer = output.slice(output.lastIndexOf(MARK) + MARK.length);
  if (!output.includes(MARK)) return undefined;
  return answer.split('\n').find((line) => line.startsWith('PATH='))?.slice('PATH='.length) || undefined;
}

// The login shell's PATH, or undefined when the shell fails or takes too long.
function shellPath(env: Environment, limitMs: number): Promise<string | undefined> {
  const shell = env['SHELL'] || DEFAULT_SHELL;
  return new Promise((resolve) => {
    let output = '';
    let drain: NodeJS.Timeout | undefined;
    let over = false;
    const child = spawn(shell, ['-i', '-l', '-c', `echo ${MARK}; /usr/bin/env`], {
      env: { ...env }, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const done = (found: string | undefined, why?: string) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(drain);
      child.stdout.destroy();
      if (why !== undefined) console.error(`PATH was not read from ${shell}: ${why}`);
      resolve(found);
    };
    const finish = (code: number | null) =>
      (code === 0 ? done(pathIn(output)) : done(undefined, `it ended with ${code}`));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(undefined, `no answer in ${limitMs} ms`);
    }, limitMs);
    // Decoded as one stream, so a letter split between two chunks stays whole.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { output = (output + chunk).slice(-OUTPUT_LIMIT); });
    child.on('error', (error) => done(undefined, error.message));
    child.on('exit', (code) => {
      clearTimeout(timer);
      drain = setTimeout(() => finish(code), DRAIN_MS);
    });
    child.on('close', finish);
  });
}

// One look-up for each environment given, which in the app is process.env: once per app run.
const lookups = new WeakMap<Environment, Promise<string | undefined>>();

function pathOnce(env: Environment, limitMs: number): Promise<string | undefined> {
  const known = lookups.get(env);
  if (known) return known;
  const looked = shellPath(env, limitMs)
    // Starting the shell can throw at once; that is a failed look-up like any other.
    .catch((error: unknown) => {
      console.error(`PATH was not read from the login shell: ${(error as Error).message}`);
      return undefined;
    })
    .then((found) => {
      // A look-up that failed is tried again at the next start.
      if (found === undefined) lookups.delete(env);
      return found;
    });
  lookups.set(env, looked);
  return looked;
}

export async function workerEnv(base: Environment, options: WorkerEnvOptions): Promise<Record<string, string | undefined>> {
  if (options.platform !== 'darwin' || options.fromTerminal) return { ...base };
  const found = await pathOnce(base, options.shellTimeoutMs ?? SHELL_TIMEOUT_MS);
  return found === undefined ? { ...base } : { ...base, PATH: found };
}

// A terminal sets TERM; launchd, which opens apps from Finder, does not.
export function startedFromTerminal(env: Environment): boolean {
  return Boolean(env['TERM'] || env['TERM_PROGRAM']);
}
