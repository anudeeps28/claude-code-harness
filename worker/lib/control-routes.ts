// POST /api/features/<project>/<fid>/pause, .../stop, .../park and .../resume: 202 with the card as it now stands.
import type { BoardCard } from './board-types.js';
import type { Action } from './controls.js';
import { allows, sendJson } from './http-json.js';
import type { Project } from './projects.js';
import { actionPath, featureOf } from './run-routes.js';
import type { RunRouteRequest } from './run-routes.js';
import type { Runs } from './runs.js';
import { readRuns } from './runs-file.js';

const ACTIONS: ReadonlySet<string> = new Set<Action>(['pause', 'stop', 'park', 'resume']);

export interface Controls {
  readonly runs: Runs;
  // The Feature's card as the board has it now.
  readonly card: (project: Project, fid: string) => Promise<BoardCard | undefined>;
}

// False when the path is not one of the four controls; nothing has been answered then.
export async function controlRoute(request: RunRouteRequest, { runs, card }: Controls): Promise<boolean> {
  const path = actionPath(request.rest, (action) => ACTIONS.has(action));
  if (path === null) return false;
  const { projectId, fid, action } = path;
  const { res } = request;
  if (!allows(res, request.method, 'POST')) return true;
  // A planning run can be controlled before it has made the Feature's folder.
  const project = featureOf(request.home, projectId, fid, ({ id }) =>
    readRuns(request.home).some((r) => r.project === id && r.fid === fid && r.kind === 'plan'));
  await runs.control(project, fid, action as Action);
  sendJson(res, 202, await cardOrKey(card, project, fid));
  return true;
}

// What was asked for has been done by now, so a card that cannot be read is no error: the answer then names the Feature only.
export async function cardOrKey(card: Controls['card'], project: Project, fid: string): Promise<BoardCard | { project: string; fid: string }> {
  try {
    const found = await card(project, fid);
    if (found !== undefined) return found;
  } catch (error) {
    console.warn(`runs: the card of ${fid} could not be read after a press: ${(error as Error).message}`);
  }
  return { project: project.id, fid };
}
