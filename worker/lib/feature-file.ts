// The one reader for the Feature, story and issue files, and the check of their folders. A symbolic link is never
// followed: it is treated as missing, with a warning that names the file by its label (never an absolute path).
import fs from 'node:fs';
import path from 'node:path';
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

const SYMLINK = (label: string): FileBytes => ({ bytes: null, warning: `${label} is a symbolic link and was not read` });

// O_NOFOLLOW (where the platform has it) makes the open itself refuse a symlink; O_NONBLOCK keeps a FIFO from hanging it.
const NOFOLLOW = fs.constants.O_NOFOLLOW as number | undefined;
const OPEN_FLAGS = fs.constants.O_RDONLY | (NOFOLLOW ?? 0) | ((fs.constants.O_NONBLOCK as number | undefined) ?? 0);

function failure(error: unknown, label: string): FileBytes {
  const code = codeOf(error);
  if (code === 'ENOENT') return { bytes: null };
  return code === 'ELOOP' ? SYMLINK(label) : { bytes: null, warning: `${label} cannot be read (${code})` };
}

// Windows has no O_NOFOLLOW: lstat first, then read by path.
function readByLstat(file: string, label: string): FileBytes {
  try {
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) return SYMLINK(label);
    if (!info.isFile()) return { bytes: null, warning: `${label} cannot be read (not a file)` };
    return { bytes: fs.readFileSync(file) };
  } catch (error) {
    return failure(error, label);
  }
}

// A missing file is null bytes with no warning; a symlink, a non-file or any other failure is null with a warning.
// Where O_NOFOLLOW exists the file is opened once, without following a link, and read from that handle, so it cannot be
// swapped between check and read. On Windows it is lstat then read by path, so that window is not closed there.
export function readFeatureBytes(file: string, label: string): FileBytes {
  if (NOFOLLOW === undefined) return readByLstat(file, label);
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, OPEN_FLAGS);
    if (!fs.fstatSync(fd).isFile()) return { bytes: null, warning: `${label} cannot be read (not a file)` };
    return { bytes: fs.readFileSync(fd) };
  } catch (error) {
    return failure(error, label);
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export interface CheckedFolder {
  readonly dir: string | null;
  readonly warning?: string;
}

// The real path of tasks/<kind>/<id> (tasks/issues for the kind 'issues', which has no id) when it lies inside the
// project's own real tasks/ and no part of the path from the project root down is a symbolic link; otherwise null with
// a warning. A missing folder is null with no warning. Build every file path from `dir`.
export function checkedFolder(projectDir: string, kind: 'features' | 'stories' | 'issues', id = ''): CheckedFolder {
  const parts = kind === 'issues' ? ['tasks', 'issues'] : ['tasks', kind, id];
  const label = parts.join('/');
  try {
    const expected = path.join(fs.realpathSync.native(projectDir), ...parts);
    const actual = fs.realpathSync.native(path.join(projectDir, ...parts));
    if (actual !== expected) return { dir: null, warning: `${label} is, or is inside, a symbolic link and was not read` };
    if (!fs.statSync(actual).isDirectory()) return { dir: null, warning: `${label} cannot be read (ENOTDIR)` };
    return { dir: actual };
  } catch (error) {
    const code = codeOf(error);
    return code === 'ENOENT' ? { dir: null } : { dir: null, warning: `${label} cannot be read (${code})` };
  }
}

export function readFeatureText(file: string, label: string): FileText {
  const read = readFeatureBytes(file, label);
  const text = read.bytes === null ? null : stripBom(read.bytes.toString('utf8'));
  return read.warning === undefined ? { text } : { text, warning: read.warning };
}
