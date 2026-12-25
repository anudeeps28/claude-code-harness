// A Feature's claim.md: which session holds it.
import path from 'node:path';
import { checkedFolder, readFeatureText } from './feature-file.js';

export interface Claim {
  // null when no session is named.
  readonly holder: string | null;
  // The holder and when it claimed, so that a claim written since can be told apart.
  readonly mark?: string;
  // Why the file could not be read.
  readonly warning?: string;
}

// null when the Feature has no folder that may be read.
export function readClaim(projectDir: string, fid: string): Claim | null {
  const folder = checkedFolder(projectDir, 'features', fid);
  if (folder.dir === null) return null;
  const { text, warning } = readFeatureText(path.join(folder.dir, 'claim.md'), 'claim.md');
  const line = (key: string): string | undefined => text?.match(new RegExp(`^${key}:[ \\t]*(\\S+)`, 'm'))?.[1];
  const holder = line('session') ?? null;
  const claim = { holder, ...(holder === null ? {} : { mark: `${holder} ${line('claimed') ?? ''}` }) };
  return warning === undefined ? claim : { ...claim, warning };
}

// Whether another session has claimed the Feature since the worker started the run `run`. A claim that already stood
// then, such as one by an earlier session of the worker when this one ended before it claimed, does not count.
export function claimedSince(claim: Claim, saved: { readonly run: string; readonly claimBefore?: string }): boolean {
  return claim.holder !== null && claim.holder !== saved.run && claim.mark !== saved.claimBefore;
}
