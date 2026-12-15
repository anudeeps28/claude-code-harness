// The one reader for every file under tasks/features/<fid>/. A symbolic link is never followed: it is treated as
// missing, with a warning that names the file by its label (never an absolute path).
import fs from 'node:fs';
import { stripBom } from './common.js';

export interface FileBytes {
  readonly bytes: Buffer | null;
  readonly warning?: string;
}

export interface FileText {
  readonly text: string | null;
  readonly warning?: string;
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'ERROR';
}

// True when `dir` is a symbolic link (a Feature folder that is one is refused).
export function isSymlink(dir: string): boolean {
  try {
    return fs.lstatSync(dir).isSymbolicLink();
  } catch {
    return false;
  }
}

// A missing file is null bytes with no warning; a symlink, a non-file or any other failure is null with a warning.
export function readFeatureBytes(file: string, label: string): FileBytes {
  try {
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) return { bytes: null, warning: `${label} is a symbolic link and was not read` };
    if (!info.isFile()) return { bytes: null, warning: `${label} cannot be read (not a file)` };
    return { bytes: fs.readFileSync(file) };
  } catch (error) {
    const code = codeOf(error);
    return code === 'ENOENT' ? { bytes: null } : { bytes: null, warning: `${label} cannot be read (${code})` };
  }
}

export function readFeatureText(file: string, label: string): FileText {
  const read = readFeatureBytes(file, label);
  const text = read.bytes === null ? null : stripBom(read.bytes.toString('utf8'));
  return read.warning === undefined ? { text } : { text, warning: read.warning };
}
