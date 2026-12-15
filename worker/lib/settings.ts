import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Settings {
  readonly port: number;
}

const DEFAULT_PORT = 4000;

export function harnessHome(env: NodeJS.ProcessEnv): string {
  const configured = env['HARNESS_HOME'];
  return configured !== undefined && configured !== '' ? configured : path.join(os.homedir(), '.harness');
}

// Writes a file atomically: a temp file in the same folder, then a rename.
export function writeFileAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parsePort(value: unknown, key: string): number {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${key} must be a whole number from 0 to 65535, got ${JSON.stringify(value)}`);
  }
  return port;
}

export function readSettings(home: string, env: NodeJS.ProcessEnv): Settings {
  const file = path.join(home, 'settings.json');
  let filePort: number = DEFAULT_PORT;
  if (fs.existsSync(file)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    } catch {
      throw new Error(`${file} is not valid JSON`);
    }
    const value = (parsed as { port?: unknown } | null)?.port;
    if (value !== undefined) filePort = parsePort(value, '"port" in settings.json');
  } else {
    writeFileAtomic(file, JSON.stringify({ port: DEFAULT_PORT }));
  }
  const fromEnv = env['HARNESS_WORKER_PORT'];
  if (fromEnv !== undefined && fromEnv !== '') return { port: parsePort(fromEnv, 'HARNESS_WORKER_PORT') };
  return { port: filePort };
}
