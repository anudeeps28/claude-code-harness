// The stamp of a file, as its modified time and size, to tell that it has changed. No link is followed.
import fs from 'node:fs';

// The files already said to be unreadable, so that each is logged once.
const logged = new Set<string>();

// Empty for a missing file; any other failure is its code, logged once, so that a file that stops being readable
// counts as changed.
export function failedStamp(file: string, error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code ?? 'ERROR';
  if (code === 'ENOENT') return '';
  if (!logged.has(file)) {
    logged.add(file);
    console.warn(`events: a file of a project cannot be read (${code}): ${file}`);
  }
  return code;
}

const written = ({ mtimeNs, size }: fs.BigIntStats): string => `${mtimeNs}:${size}`;

export function stampOf(file: string): string {
  try {
    return written(fs.lstatSync(file, { bigint: true }));
  } catch (error) {
    return failedStamp(file, error);
  }
}

// As `stampOf`, without holding up the worker on a slow disk.
export async function laterStampOf(file: string): Promise<string> {
  try {
    return written(await fs.promises.lstat(file, { bigint: true }));
  } catch (error) {
    return failedStamp(file, error);
  }
}
