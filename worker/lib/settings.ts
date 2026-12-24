import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepFromChildren } from './child-env.js';
import { OWNER_FILE, OWNER_FOLDER, stripBom } from './common.js';

export interface Settings {
  readonly port: number;
}

export interface RunSettings {
  // The claude to run; absent means the one on PATH.
  readonly claudePath?: string;
  readonly auth: 'login' | 'apiKeyEnv';
  // The name of the environment variable that holds the person's own API key, never the key.
  readonly apiKeyEnv?: string;
  readonly allowCommitPush: boolean;
  readonly acceptUnlistedCommands: boolean;
  // How many builds and planning runs the worker has going at once.
  readonly slots: number;
  // How long a run may go without a new step before it shows as stuck.
  readonly watchdogMinutes: number;
}

export type HistoryDays = 30 | 90 | 365 | 'forever';

const DEFAULT_PORT = 4000;
export const DEFAULT_SLOTS = 5;
const MAX_SLOTS = 5;
const DEFAULT_WATCHDOG_MINUTES = 30;

function parseSlots(value: unknown): number {
  if (value === undefined) return DEFAULT_SLOTS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_SLOTS) {
    throw new Error(`"slots" in settings.json must be a whole number from 1 to ${MAX_SLOTS}`);
  }
  return value;
}

function parseWatchdog(value: unknown): number {
  if (value === undefined) return DEFAULT_WATCHDOG_MINUTES;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error('"watchdogMinutes" in settings.json must be a whole number from 1');
  }
  return value;
}

export function harnessHome(env: NodeJS.ProcessEnv): string {
  const configured = env['HARNESS_HOME'];
  return configured !== undefined && configured !== '' ? configured : path.join(os.homedir(), '.harness');
}

// Writes a file of the worker home atomically: a temp file in the same folder, then a rename. The file is its owner's
// alone, and so is a folder made for it; one that is there keeps its mode.
export function writeFileAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: OWNER_FOLDER });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode: OWNER_FILE });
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

function parseSwitch(value: unknown, key: string): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new Error(`"${key}" in settings.json must be true or false`);
  return value;
}

// No message here repeats a value: a key pasted into the wrong field must not reach a log.
function parseRunSettings(file: Readonly<Record<string, unknown>>): RunSettings {
  const { claudePath, auth = 'login', apiKeyEnv } = file;
  if (claudePath !== undefined && (typeof claudePath !== 'string' || claudePath === '')) {
    throw new Error('"claudePath" in settings.json must be the path of the claude program');
  }
  if (auth !== 'login' && auth !== 'apiKeyEnv') throw new Error('"auth" in settings.json must be "login" or "apiKeyEnv"');
  const named = typeof apiKeyEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv);
  if ((apiKeyEnv !== undefined || auth === 'apiKeyEnv') && !named) {
    throw new Error('"apiKeyEnv" in settings.json must be the name of an environment variable, not the key itself');
  }
  if (named) keepFromChildren(apiKeyEnv);
  return {
    ...(claudePath === undefined ? {} : { claudePath }),
    auth,
    ...(named ? { apiKeyEnv } : {}),
    allowCommitPush: parseSwitch(file['allowCommitPush'], 'allowCommitPush'),
    acceptUnlistedCommands: parseSwitch(file['acceptUnlistedCommands'], 'acceptUnlistedCommands'),
    slots: parseSlots(file['slots']),
    watchdogMinutes: parseWatchdog(file['watchdogMinutes']),
  };
}

// The settings in the file; a file that is absent is written with the default port.
function readSettingsFile(home: string): Readonly<Record<string, unknown>> {
  const file = path.join(home, 'settings.json');
  if (!fs.existsSync(file)) {
    writeFileAtomic(file, JSON.stringify({ port: DEFAULT_PORT }));
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    return (parsed ?? {}) as Readonly<Record<string, unknown>>;
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
}

// A message about settings.json as the board and a card may show it: without the path of the worker home.
export const withoutHome = (home: string, message: string): string =>
  message.split(path.join(home, 'settings.json')).join('settings.json in the worker home');

export function readSettings(home: string, env: NodeJS.ProcessEnv): Settings {
  const file = readSettingsFile(home);
  const filePort = file['port'] === undefined ? DEFAULT_PORT : parsePort(file['port'], '"port" in settings.json');
  const fromEnv = env['HARNESS_WORKER_PORT'];
  if (fromEnv !== undefined && fromEnv !== '') return { port: parsePort(fromEnv, 'HARNESS_WORKER_PORT') };
  return { port: filePort };
}

// What a run needs from the same file; read at each start, so an edit counts without a restart.
export function readRunSettings(home: string): RunSettings {
  return parseRunSettings(readSettingsFile(home));
}

// How long step, proof and side-chat files are kept.
export function readHistoryDays(home: string): HistoryDays {
  const { historyDays = 90 } = readSettingsFile(home);
  if (historyDays !== 30 && historyDays !== 90 && historyDays !== 365 && historyDays !== 'forever') {
    throw new Error('"historyDays" in settings.json must be 30, 90, 365 or "forever"');
  }
  return historyDays;
}
