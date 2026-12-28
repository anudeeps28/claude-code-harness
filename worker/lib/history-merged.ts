// Whether a Feature is merged by the stricter rule the history cleanup keeps, which the board's rule (lib/proof.ts) does
// not widen: its log names a PR, and its last commit is on the base, or a merged PR of its branch holds every commit
// feature-state.md records (each story's and the panel's head), so that an older PR of the branch does not count.
import { currentLog } from './readers/progress-log.js';
import type { FeatureFacts } from './board-files.js';
import { isBranchName } from './git.js';
import { askMerged, doubtMerged, isLookupBranch, peekMerged } from './merged-prs.js';
import type { Project } from './projects.js';
import { holdsCommit, mergedAt } from './readers/git.js';

const storyCommits = ({ state }: FeatureFacts): readonly string[] =>
  state.stories.flatMap((s) => (s.status === 'committed' && s.commit ? [s.commit] : []));

function recordedCommits(facts: FeatureFacts): readonly string[] {
  const panel = facts.state.header['panel-head'];
  return [...storyCommits(facts), ...(panel ? [panel] : [])];
}

// Whether this clone can tell that `tip` holds all of them.
async function holdsAll(dir: string, tip: string, commits: readonly string[]): Promise<boolean> {
  if (commits.length === 0) return false;
  for (const sha of commits) {
    if (!(await holdsCommit(dir, tip, sha))) return false;
  }
  return true;
}

// When the Feature's PR was merged, as far as it is known now; a lookup is started when nothing fresh is kept. Null when
// it is not merged, or that cannot be told.
export async function platformMerge(facts: FeatureFacts, project: Project): Promise<{ readonly at: number | null } | null> {
  const branch = facts.state.header['feature-branch'] ?? '';
  if (!isLookupBranch(branch)) return null;
  const answer = peekMerged(project, branch);
  if (answer?.state !== 'merged') return null;
  const commits = recordedCommits(facts);
  const own = [];
  for (const pr of answer.prs ?? []) {
    if (await holdsAll(project.path, pr.headSha, commits)) own.push(pr);
  }
  if (own.length === 0) {
    doubtMerged(project, branch);
    return null;
  }
  const times = own.flatMap((pr) => (pr.at === undefined ? [] : [pr.at]));
  return { at: times.length === 0 ? null : Math.max(...times) };
}

// The whole rule, after every lookup it needs has answered.
export async function historyMerged(facts: FeatureFacts, project: Project): Promise<boolean> {
  if (!facts.hasState || !currentLog(facts).some((line) => line.event === 'pr-opened')) return false;
  const commits = storyCommits(facts);
  const head = facts.state.header['panel-head'] || commits[commits.length - 1] || '';
  const base = facts.state.header['base'] || 'main';
  if (head !== '' && (await isBranchName(project.path, base)) && (await mergedAt(project.path, head, base)) !== null) return true;
  if ((await platformMerge(facts, project)) !== null) return true;
  // A Feature that asks something is left alone until the answer has come by itself.
  const branch = facts.state.header['feature-branch'] ?? '';
  if (facts.openQuestions.length > 0 || !isLookupBranch(branch)) return false;
  await askMerged(project, branch);
  return (await platformMerge(facts, project)) !== null;
}
