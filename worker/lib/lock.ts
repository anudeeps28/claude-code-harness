// A lock on a file of the worker home, so that workers on one home take turns to rewrite it.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OWNER_FOLDER } from './common.js';

// A lock this old was left by a worker that died holding it: a write takes milliseconds.
const LOCK_STALE_MS = 5000;
const LOCK_GIVE_UP_MS = 15000;
const LOCK_POLL_MS = 10;
const LOCK_HELD: ReadonlySet<string> = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES']);
const sleeper = new Int32Array(new SharedArrayBuffer(4));

function isStale(file: string): boolean {
  try {
    return Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS;
  } catch {
    // Released in the meantime.
    return false;
  }
}

// Removes the lock folder if it is empty. A new holder's folder never is, so it is never removed.
function removeEmpty(lock: string): void {
  try {
    fs.rmdirSync(lock);
  } catch {
    // Held again, or already gone.
  }
}

// Removes only the stale files it saw, each named after one holder, so a newer holder's lock is left alone.
function clearStale(lock: string): void {
  try {
    for (const holder of fs.readdirSync(lock)) {
      const file = path.join(lock, holder);
      if (isStale(file)) fs.rmSync(file, { force: true });
    }
  } catch {
    // Released in the meantime.
    return;
  }
  removeEmpty(lock);
}

// The lock is a folder holding one file named after its holder. It is renamed into place with that file in it, which
// fails while another holder's is there. Returns the holder's name.
function acquire(lock: string): string {
  const holder = randomUUID();
  const staged = `${lock}.${holder}`;
  const until = Date.now() + LOCK_GIVE_UP_MS;
  fs.mkdirSync(staged);
  try {
    fs.writeFileSync(path.join(staged, holder), '');
    for (;;) {
      try {
        // The age of a lock counts from when it was taken, not from when the wait for it began.
        const now = new Date();
        fs.utimesSync(path.join(staged, holder), now, now);
        fs.renameSync(staged, lock);
        return holder;
      } catch (error) {
        // Windows answers EPERM or EACCES for a folder that is there.
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (!LOCK_HELD.has(code) || Date.now() >= until) throw error;
        clearStale(lock);
        Atomics.wait(sleeper, 0, 0, LOCK_POLL_MS);
      }
    }
  } finally {
    // Nothing is left here once it was renamed.
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

// Runs `work` while holding `<file>.lock`.
export function withLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: OWNER_FOLDER });
  const holder = acquire(lock);
  try {
    return work();
  } finally {
    fs.rmSync(path.join(lock, holder), { force: true });
    removeEmpty(lock);
  }
}
