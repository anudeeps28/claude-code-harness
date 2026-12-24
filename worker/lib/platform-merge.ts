// Whether a Feature is merged by the code platform's word: a merged PR of its branch counts only when it holds every
// commit feature-state.md records (each story's and the panel's head), so that an older PR of the branch does not.
import type { FeatureFacts } from './board-files.js';
import { doubtMerged, isLookupBranch, peekMerged } from './merged-prs.js';
import type { Project } from './projects.js';
import { holdsCommit } from './readers/git.js';

function recordedCommits({ state }: FeatureFacts): readonly string[] {
  const stories = state.stories.flatMap((s) => (s.status === 'committed' && s.commit ? [s.commit] : []));
  return [...stories, ...(state.header['panel-head'] ? [state.header['panel-head']] : [])];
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
