// Git facts about a Feature's last commit and its base branch. A sha that is not 4 to 40 hex digits and a base that is not a
// plain branch name are refused before git runs; git always gets an argument array, never a shell string.
import { execFile } from 'node:child_process';

const SHA = /^[0-9a-f]{4,40}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const TIMEOUT_MS = 15000;

interface GitResult {
  readonly code: number;
  readonly out: string;
}

function run(projectDir: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', ['-C', projectDir, ...args], { timeout: TIMEOUT_MS }, (error, stdout) => {
      if (error === null) resolve({ code: 0, out: stdout });
      else resolve({ code: typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 128, out: '' });
    });
  });
}

// The ref that holds `sha`: the local base, else origin/<base> (a clone's local branch may be behind), else null.
async function refHolding(projectDir: string, sha: string, base: string): Promise<string | null> {
  if (!SHA.test(sha) || !BRANCH.test(base)) return null;
  for (const ref of [base, `origin/${base}`]) {
    if ((await run(projectDir, ['merge-base', '--is-ancestor', sha, ref])).code === 0) return ref;
  }
  return null;
}

export async function isAncestor(projectDir: string, sha: string, base: string): Promise<boolean> {
  return (await refHolding(projectDir, sha, base)) !== null;
}

function seconds(text: string): number | null {
  const first = text.split('\n').find((l) => /^\d+$/.test(l.trim()));
  return first === undefined ? null : Number(first.trim()) * 1000;
}

// When `sha` reached the base, in ms: the committer date of the first merge commit on the way from `sha` to the base,
// or of `sha` itself when the base got it by fast-forward. Null when it is not on the base; `at` is null when git gave no date.
export async function mergedAt(projectDir: string, sha: string, base: string): Promise<{ readonly at: number | null } | null> {
  const ref = await refHolding(projectDir, sha, base);
  if (ref === null) return null;
  return { at: await commitDate(projectDir, sha, ref) };
}

interface Step {
  readonly sha: string;
  readonly parents: number;
  readonly at: number | null;
}

// The base's own first-parent line after `sha`, oldest first (a merge of the base into the Feature branch is never on it).
async function baseLine(projectDir: string, sha: string, ref: string): Promise<readonly Step[]> {
  const res = await run(projectDir, ['rev-list', '--first-parent', '--reverse', '--format=%H %ct %P', ref, `^${sha}`]);
  if (res.code !== 0) return [];
  return res.out.split('\n').flatMap((line) => {
    const [h, ct, ...parents] = line.trim().split(/\s+/);
    return h !== undefined && SHA.test(h) && ct !== undefined && /^\d+$/.test(ct) ? [{ sha: h, parents: parents.length, at: Number(ct) * 1000 }] : [];
  });
}

// Containment only grows along the line, so the first commit holding `sha` is found by halving.
async function firstHolding(projectDir: string, sha: string, line: readonly Step[]): Promise<Step | null> {
  let low = 0;
  let high = line.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const held = (await run(projectDir, ['merge-base', '--is-ancestor', sha, line[mid]!.sha])).code === 0;
    if (held) high = mid;
    else low = mid + 1;
  }
  return line[low] ?? null;
}

// The merge INTO the base: the first commit on the base's first-parent line that holds `sha`, when it is a merge.
// A fast-forward (no merge) falls back to sha's own date, then null.
async function commitDate(projectDir: string, sha: string, ref: string): Promise<number | null> {
  const entry = await firstHolding(projectDir, sha, await baseLine(projectDir, sha, ref));
  if (entry !== null && entry.parents > 1 && entry.at !== null) return entry.at;
  const own = await run(projectDir, ['log', '-1', '--format=%ct', sha]);
  return own.code === 0 ? seconds(own.out) : null;
}
