// A commit's whole history, read once by one git program for each tip: for every commit in it, when it came onto the
// tip's own line. It answers for all of a project's Features what would take several programs for each story commit.
import { streamGit } from '../git.js';
import { HISTORY_FAILED_MS, HISTORY_TIMEOUT_MS, limited, noted, once } from './git-cache.js';

// A merge commit's line names each parent: room for thousands of them.
const LINE_MAX = 1024 * 1024;
const LINE = /^([0-9a-f]{40,64}) (\d*) ?([0-9a-f ]*)$/;

interface Commit {
  readonly at: number | null;
  readonly parents: readonly string[];
}

// Commit id -> the date (ms) of the first merge commit on the tip's first-parent line that holds it, else its own date
// (a fast-forward). Null when git gives no date.
type Arrivals = ReadonlyMap<string, number | null>;

// The tip and its first parents, oldest first.
function lineOf(commits: ReadonlyMap<string, Commit>, tip: string): readonly string[] {
  const line: string[] = [];
  for (let sha: string | undefined = tip; sha !== undefined && commits.has(sha); sha = commits.get(sha)?.parents[0]) line.push(sha);
  return line.reverse();
}

function arrivals(commits: ReadonlyMap<string, Commit>, tip: string): Arrivals {
  const line = lineOf(commits, tip);
  const onLine = new Set(line);
  const found = new Map<string, number | null>();
  const mergeDate = (sha: string | undefined): number | null => {
    const commit = sha === undefined ? undefined : commits.get(sha);
    return commit !== undefined && commit.parents.length > 1 ? commit.at : null;
  };
  line.forEach((sha, i) => {
    // A commit of the line itself is looked for after it, in the next one.
    found.set(sha, mergeDate(line[i + 1]) ?? commits.get(sha)?.at ?? null);
    // What this commit is the first of the line to hold.
    const next = [...(commits.get(sha)?.parents ?? [])];
    for (let held = next.pop(); held !== undefined; held = next.pop()) {
      const commit = commits.get(held);
      if (commit === undefined || onLine.has(held) || found.has(held)) continue;
      found.set(held, mergeDate(sha) ?? commit.at);
      next.push(...commit.parents);
    }
  });
  return found;
}

async function readArrivals(dir: string, tip: string): Promise<Arrivals | null> {
  const commits = new Map<string, Commit>();
  const take = (piece: string): void => {
    const [, sha, at = '', parents = ''] = LINE.exec(piece.replace(/\r$/, '')) ?? [];
    if (sha !== undefined) commits.set(sha, { at: at === '' ? null : Number(at) * 1000, parents: parents.split(' ').filter(Boolean) });
  };
  const command = ['log', '--no-show-signature', '--format=%H %ct %P', tip, '--'];
  const run = await limited(() => streamGit(dir, command, take, { timeoutMs: HISTORY_TIMEOUT_MS, pieceMax: LINE_MAX }));
  noted(dir, command, run, run.code !== 0);
  return run.code === 0 ? arrivals(commits, tip) : null;
}

// Null when git cannot say.
export const arrivalsAt = (dir: string, tip: string): Promise<Arrivals | null> =>
  once({ dir, key: ['arrivals', tip], of: [tip], tips: [tip], failedForMs: HISTORY_FAILED_MS }, () => readArrivals(dir, tip));
