// "Waiting on you": a run whose turn ended and left nothing that already asks for the person or ends the run.
import { loadFeature } from './board-files.js';
import type { Project } from './projects.js';
import { atGate } from './readers/feature-state.js';
import { nothingLeft } from './slots.js';

// Whether the Feature's files hold an open question, a plan gate, a stuck story, a PR or a finish. A run with one of
// them ends at the end of its turn and its card says which; any other stays and waits. Read each time, never remembered.
// `began`: when the run did (ms). A planning run writes its questions before its gate, so for it only the gate counts.
export function saidByFiles(project: Project, fid: string, planning = false, began?: number): boolean {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts === null) return false;
  const gate = atGate(facts.state.header);
  const stuck = facts.state.stories.some((story) => story.status === 'stuck');
  if (planning) return gate;
  return gate || stuck || facts.openQuestions.length > 0 || nothingLeft(project, fid, began);
}
