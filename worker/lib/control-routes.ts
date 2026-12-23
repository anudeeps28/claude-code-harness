// POST /api/features/<project>/<fid>/pause, .../stop, .../park and .../resume: 202 with the card as it now stands.
import type { BoardCard } from './board-types.js';
import type { Action } from './controls.js';
import { sendError, sendJson } from './http-json.js';
import type { Project } from './projects.js';
import { featureOf } from './run-routes.js';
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
  const parts = request.rest.split('/').map((p) => decodeURIComponent(p));
  const [projectId = '', fid = '', action = ''] = parts;
  if (parts.length !== 3 || !ACTIONS.has(action)) return false;
  const { res } = request;
  if (request.method !== 'POST') {
    res.setHeader('allow', 'POST');
    sendError(res, 405, `method ${request.method} is not allowed here`);
    return true;
  }
  // A planning run can be controlled before it has made the Feature's folder.
  const project = featureOf(request.home, projectId, fid, ({ id }) =>
    readRuns(request.home).some((r) => r.project === id && r.fid === fid && r.kind === 'plan'));
  await runs.control(project, fid, action as Action);
  sendJson(res, 202, await cardOrKey(card, project, fid));
  return true;
}

// The control has been done by now, so a card that cannot be read is no error: the answer then names the Feature only.
async function cardOrKey(card: Controls['card'], project: Project, fid: string): Promise<BoardCard | { project: string; fid: string }> {
  try {
    const found = await card(project, fid);
    if (found !== undefined) return found;
  } catch (error) {
    console.warn(`runs: the card of ${fid} could not be read after a control: ${(error as Error).message}`);
  }
  return { project: project.id, fid };
}
