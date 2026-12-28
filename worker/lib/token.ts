// The API token: <home>/token, 32 random bytes in hex, created once. Only its owner may read it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OWNER_FILE, OWNER_FOLDER, stripBom } from './common.js';

const TOKEN_PATTERN = /^[0-9a-f]{64}$/i;

// The token of this home, written now when there is none. The create is exclusive, so an existing one is never replaced.
export function ensureToken(home: string): string {
  const file = path.join(home, 'token');
  fs.mkdirSync(home, { recursive: true, mode: OWNER_FOLDER });
  try {
    fs.writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: OWNER_FILE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // A file that was there already may be open to others. Windows has no such mode bits.
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, OWNER_FILE);
  const token = stripBom(fs.readFileSync(file, 'utf8')).trim();
  // The message names the file, never what it holds.
  if (!TOKEN_PATTERN.test(token)) throw new Error(`${file} does not hold a token of 64 hex characters: delete it and start the worker again`);
  return token;
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

// True when `header` is `Bearer <token>` or `Bearer <pass>`. All sides are hashed and both are always compared, so
// the time says nothing about a guess, nor about which of the two it came near.
export function tokenMatches(header: string | undefined, token: string, pass: string): boolean {
  const given = header?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (given === undefined) return false;
  const hashed = digest(given);
  const isToken = timingSafeEqual(hashed, digest(token));
  const isPass = timingSafeEqual(hashed, digest(pass));
  return isToken || isPass;
}
