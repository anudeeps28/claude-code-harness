// Git facts about a Feature's last commit and its base branch. A sha that is not 4 to 40 hex digits and a base that is not a
// branch name (git.ts isBranchName) are refused before any history is read; git always gets an argument array, never a shell string.
import { isBranchName, runGit } from '../git.js';

const SHA = /^[0-9a-f]{4,40}$/;

interface GitResult {
  readonly code: number;
  readonly out: string;
}

// The one git runner (../git.ts), in the project folder; the result is shaped for the readers below.
async function run(projectDir: string, args: readonly string[]): Promise<GitResult> {
  const result = await runGit(projectDir, args);
  return { code: result.code, out: result.stdout };
}

// Whether `sha` is on the local base, or on origin/<base> (a clone's local branch may be behind). False when git cannot say.
export async function isAncestor(projectDir: string, sha: string, base: string): Promise<boolean> {
  if (!SHA.test(sha) || !(await isBranchName(projectDir, base))) return false;
  for (const ref of [base, `origin/${base}`]) {
    if ((await run(projectDir, ['merge-base', '--is-ancestor', sha, ref])).code === 0) return true;
  }
  return false;
}

// Whether the history of `tip` holds `sha`, `tip` itself included. False when this clone cannot tell.
export async function holdsCommit(projectDir: string, tip: string, sha: string): Promise<boolean> {
  if (!SHA.test(sha) || !SHA.test(tip)) return false;
  if (sha.length >= 7 && tip.startsWith(sha)) return true;
  return (await run(projectDir, ['merge-base', '--is-ancestor', sha, tip])).code === 0;
}
