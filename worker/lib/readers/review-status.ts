// Reads review/status.log, one line per check of the Feature panel as panel-status.js writes it:
// `check=<name> findings=<n> result=<clean|findings|failed> updated=<iso>`. A failed check did not report.
import fs from 'node:fs';
import path from 'node:path';
import { readFeatureText } from '../feature-file.js';

export interface ReviewStatus {
  // How many checks have reported.
  readonly done: number;
  readonly warnings: readonly string[];
}

const LINE = /^check=(\S+)\s.*?\bresult=(clean|findings)\b/;

// The review folder itself is not followed when it is a symbolic link.
function folderRefusal(dir: string, label: string): string | null {
  try {
    return fs.lstatSync(dir).isSymbolicLink() ? `${label} is a symbolic link and was not read` : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'ERROR';
    return code === 'ENOENT' ? null : `${label} cannot be read (${code})`;
  }
}

export function readReviewStatus(featureDir: string, label: string): ReviewStatus {
  const dir = path.join(featureDir, 'review');
  const named = [label, 'review'].join('/');
  const refused = folderRefusal(dir, named);
  if (refused !== null) return { done: 0, warnings: [refused] };
  const read = readFeatureText(path.join(dir, 'status.log'), [named, 'status.log'].join('/'));
  const names = (read.text ?? '').split(/\r?\n/).flatMap((line) => LINE.exec(line.trim())?.[1] ?? []);
  return { done: new Set(names).size, warnings: read.warning === undefined ? [] : [read.warning] };
}
