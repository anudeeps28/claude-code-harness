// A Feature's claim.md: which session holds it.
import path from 'node:path';
import { checkedFolder, readFeatureText } from './feature-file.js';

export interface Claim {
  // null when no session is named.
  readonly holder: string | null;
  // Why the file could not be read.
  readonly warning?: string;
}

// null when the Feature has no folder that may be read.
export function readClaim(projectDir: string, fid: string): Claim | null {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return null;
  const { text, warning } = readFeatureText(path.join(folder.dir, 'claim.md'), 'claim.md');
  const holder = text?.match(/^session:[ \t]*(\S+)/m)?.[1] ?? null;
  return warning === undefined ? { holder } : { holder, warning };
}
