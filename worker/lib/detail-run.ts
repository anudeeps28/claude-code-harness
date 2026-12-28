// What the detail holds for the run screen beside the board card: the feature line, the tests and the agents.
import type { FeatureFacts } from './board-files.js';
import { storyMoved } from './board-classify.js';
import type { BoardCard } from './board-types.js';
import { featureLine } from './feature-line.js';
import type { LineEntry } from './feature-line.js';
import type { Proof } from './proof.js';
import { runAgents } from './run-agents.js';
import type { AgentRow } from './run-agents.js';
import { runState } from './run-state.js';
import type { RunSigns } from './run-state.js';
import type { RunEntry } from './runs-file.js';
import { stepSummary } from './step-summary.js';

export interface RunParts {
  readonly card: BoardCard | null;
  readonly featureLine: readonly LineEntry[];
  // The count of the story that finished last among those that have one; null when none has. Never added up:
  // each story's run mostly holds the same tests again.
  readonly tests: { readonly passed: number; readonly total: number } | null;
  readonly agents: readonly AgentRow[];
}

const COUNT = /^(\d+)\/(\d+)$/;

// Where a finish time is missing or both are equal, the later story in the file wins.
function testsOf(facts: FeatureFacts): RunParts['tests'] {
  let last: { readonly tests: RunParts['tests']; readonly at: number } | null = null;
  for (const story of facts.state.stories) {
    const found = COUNT.exec(story['tests'] ?? '');
    if (found === null) continue;
    const at = Date.parse(story['finished'] ?? '');
    // False when either time is NaN, so the later story in the file takes over.
    if (last !== null && at < last.at) continue;
    last = { tests: { passed: Number(found[1]), total: Number(found[2]) }, at };
  }
  return last?.tests ?? null;
}

export interface RunSource {
  readonly projectDir: string;
  // The files' facts put right by the proof; null when the state cannot be read.
  readonly facts: FeatureFacts | null;
  readonly proof: Proof | null;
  readonly commits: readonly { readonly sha: string }[];
  // The Feature's board card, when the board has one.
  readonly card: BoardCard | undefined;
  readonly signs: RunSigns;
  // The worker's saved run of the Feature, when it has had one.
  readonly saved: RunEntry | undefined;
}

export function runParts({ projectDir, facts, proof, commits, card, signs, saved }: RunSource): RunParts {
  if (facts === null || proof === null || card === undefined) {
    return { card: card ?? null, featureLine: [], tests: facts === null ? null : testsOf(facts), agents: [] };
  }
  const run = runState(card, proof, signs);
  const agents = runAgents({
    steps: stepSummary(projectDir, facts.fid), run, started: storyMoved(facts, proof), atWork: signs.atWork ?? null, saved,
    step: facts.state.stories.find((s) => s.status === 'running')?.['step'] ?? '',
    phase: facts.state.header['phase'] ?? '', now: Date.now(),
  });
  return { card, featureLine: featureLine({ facts, commits, card, proof, run }), tests: testsOf(facts), agents };
}
