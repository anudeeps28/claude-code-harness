// Brings a project's base branch up to date before a build: a fetch, and a fast-forward of a clean checkout of it.
// Nothing is stashed, reset, switched or forced.
import { isBranchName, quietFetch, runGit } from './git.js';
import type { GitRun } from './git.js';
import { HttpError } from './http-json.js';
import type { Project } from './projects.js';

// A refusal that cost a trip to the network: it is held back longer.
export class CostlyRefusal extends HttpError {
  constructor(message: string) {
    super(409, message);
  }
}

export interface Updated {
  // What the card says about a build that starts although nothing could be fetched.
  readonly note?: string;
}

const FETCH_TIMEOUT_MS = 60000;
// git must not be killed while it writes the folder, so this is only the limit for one that hangs.
const MERGE_TIMEOUT_MS = 10 * 60 * 1000;
const NO_ORIGIN = 'no origin: built from the local ';

const refuse = (why: string): HttpError => new HttpError(409, why);

// What can be told without the network: the folder is a clean checkout of `base`.
export async function checkClean(project: Project, base: string): Promise<void> {
  const dir = project.path;
  if ((await runGit(dir, ['rev-parse', '--is-inside-work-tree'])).code !== 0) throw refuse(`Waiting: ${project.id} is not a git repository`);
  if (!(await isBranchName(dir, base))) throw refuse(`Waiting: base "${base}" is not a valid branch name`);
  // The worker and the runs write under tasks/ themselves, so that does not count.
  // Without the optional lock git does not write the index, so it is never locked while the person works in the folder.
  const status = await runGit(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude)tasks']);
  // Read last, as the status of a large folder takes a while and the branch must still be `base` when this returns.
  const head = await runGit(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = head.code === 0 ? head.stdout.trim() : '';
  if (branch !== base) {
    const where = branch === '' ? 'is not on a branch' : `is on branch ${branch}`;
    throw refuse(`Waiting: ${project.id} ${where}, switch it to ${base}`);
  }
  if (status.code !== 0) throw refuse(`Waiting: git could not read the state of ${project.id}`);
  if (status.stdout.trim() !== '') throw refuse(`Waiting: ${project.id} has uncommitted changes, commit or remove them`);
}

// git and ssh must fail rather than ask for a login, in a terminal or in a window.
async function quietEnv(dir: string): Promise<Readonly<Record<string, string>>> {
  const own =
    process.env['GIT_SSH'] !== undefined ||
    process.env['GIT_SSH_COMMAND'] !== undefined ||
    (await runGit(dir, ['config', '--get', 'core.sshCommand'])).code === 0;
  return {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    ...(own ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
}

// The files git lists in the lines it indents, when it will not write over them.
function inTheWay(said: string): string {
  if (!said.includes('would be overwritten')) return '';
  return said.split('\n').filter((line) => line.startsWith('\t')).map((line) => line.trim()).join(', ');
}

async function fastForward(project: Project, base: string, tracking: string): Promise<void> {
  // An ignored file of the person's is not replaced by one that origin tracks. In English, so that the files can be read.
  const args = ['-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-overwrite-ignore', '--quiet', tracking];
  const merged = await runGit(project.path, args, { timeoutMs: MERGE_TIMEOUT_MS, env: { LC_ALL: 'C' } });
  if (merged.code === 0) return;
  const files = inTheWay(merged.stderr ?? '');
  if (files !== '') throw new CostlyRefusal(`Waiting: origin/${base} of ${project.id} would replace ${files}, move it away`);
  throw new CostlyRefusal(`Waiting: ${base} of ${project.id} cannot be fast-forwarded to origin/${base}, bring it up to date`);
}

// `<dir>\n<base>` -> the fetch of it that is on.
let fetching: ReadonlyMap<string, Promise<GitRun>> = new Map();

async function fetchNow(dir: string, base: string): Promise<GitRun> {
  const options = { timeoutMs: FETCH_TIMEOUT_MS, env: await quietEnv(dir) };
  return quietFetch(dir, `+refs/heads/${base}:refs/remotes/origin/${base}`, options, ['-c', 'core.askPass=']);
}

// Fetches `base` from origin. It moves origin/<base> only: no local branch, not the index, not the working tree. Who asks
// while a fetch of it is on is given that one, as two at once can fail on the lock of origin/<base>.
export function fetchBase(dir: string, base: string): Promise<GitRun> {
  const key = `${dir}\n${base}`;
  const on = fetching.get(key);
  if (on !== undefined) return on;
  const run = fetchNow(dir, base).finally(() => (fetching = new Map([...fetching].filter(([other]) => other !== key))));
  fetching = new Map([...fetching, [key, run]]);
  return run;
}

// `still` throws when the start is no longer wanted: a fetch can take a minute, and main is then left where it is.
export async function updateBase(project: Project, base: string, still: () => void): Promise<Updated> {
  const dir = project.path;
  await checkClean(project, base);
  if ((await runGit(dir, ['remote', 'get-url', 'origin'])).code !== 0) return { note: `${NO_ORIGIN}${base}` };
  const tracking = `refs/remotes/origin/${base}`;
  const fetched = await fetchBase(dir, base);
  if (fetched.code !== 0) throw new CostlyRefusal(`Waiting: ${base} of ${project.id} could not be fetched from origin`);
  // The person may have worked in the folder meanwhile, and a merge moves whatever branch is checked out.
  await checkClean(project, base);
  still();
  await fastForward(project, base, tracking);
  return {};
}
