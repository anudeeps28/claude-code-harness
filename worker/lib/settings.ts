import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripBom } from './common.js';

export interface Settings {
  readonly port: number;
  // How many Features may build at once.
  readonly slots: number;
}

const DEFAULT_PORT = 4000;
export const DEFAULT_SLOTS = 5;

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

function parsePort(value: unknown, key: string): number {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${key} must be a whole number from 0 to 65535, got ${JSON.stringify(value)}`);
  }
  return port;
}

function parseSlots(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`"slots" in settings.json must be a whole number from 1, got ${JSON.stringify(value)}`);
  }
  return value;
}

// The settings the file holds. A home without the file gets one with the default port.
function fileSettings(file: string): Settings {
  if (!fs.existsSync(file)) {
    writeFileAtomic(file, JSON.stringify({ port: DEFAULT_PORT }));
    return { port: DEFAULT_PORT, slots: DEFAULT_SLOTS };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
  const { port, slots } = (parsed ?? {}) as { port?: unknown; slots?: unknown };
  return {
    port: port === undefined ? DEFAULT_PORT : parsePort(port, '"port" in settings.json'),
    slots: slots === undefined ? DEFAULT_SLOTS : parseSlots(slots),
  };
}

export function readSettings(home: string, env: NodeJS.ProcessEnv): Settings {
  const settings = fileSettings(path.join(home, 'settings.json'));
  const fromEnv = env['HARNESS_WORKER_PORT'];
  if (fromEnv === undefined || fromEnv === '') return settings;
  return { ...settings, port: parsePort(fromEnv, 'HARNESS_WORKER_PORT') };
}
