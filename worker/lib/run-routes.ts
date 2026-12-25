// POST /api/features/<project>/<fid>/start, and GET .../stream and .../steps.
import type { ServerResponse } from 'node:http';
import { ID_PATTERN } from './common.js';
import { checkedFolder } from './feature-file.js';
import { allows, HttpError, sendJson } from './http-json.js';
import { readProjects } from './projects.js';
import type { Project } from './projects.js';
import type { RunStreams } from './run-stream.js';
import type { Scheduler } from './scheduler.js';
import { sendSteps } from './step-routes.js';

export interface RunRouteRequest {
  readonly res: ServerResponse;
  readonly home: string;
  readonly method: string;
  // The raw path after /api/features/, so that a `..` in it is still there to be refused.
  readonly rest: string;
  readonly query: URLSearchParams;
}

const METHODS: Readonly<Record<string, string>> = { start: 'POST', stream: 'GET', steps: 'GET' };

// The registered project of a path that names it and one of its Features; a 400 or a 404 otherwise.
// `known`: whether a Feature with no folder counts all the same.
export function featureOf(home: string, projectId: string, fid: string, known: (project: Project) => boolean = () => false): Project {
  if (!ID_PATTERN.test(projectId) || !ID_PATTERN.test(fid)) throw new HttpError(400, 'the path must name a project id and a feature id');
  const project = readProjects(home).find((p) => p.id === projectId);
  if (project === undefined) throw new HttpError(404, `unknown project: ${projectId}`);
  if (checkedFolder(project.path, 'features', fid).dir === null && !known(project)) throw new HttpError(404, `unknown feature: ${fid}`);
  return project;
}

function openStream(res: ServerResponse, streams: RunStreams, project: string, fid: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  streams.add(project, fid, res);
}

// The decoded parts of `<project>/<fid>/<action>`; null for a path of another shape or with an action that is not the
// route's.
export function actionPath(rest: string, isAction: (action: string) => boolean) {
  const parts = rest.split('/').map((p) => decodeURIComponent(p));
  const [projectId = '', fid = '', action = ''] = parts;
  return parts.length === 3 && isAction(action) ? { projectId, fid, action } : null;
}

// False when the path is not one of the three run routes; nothing has been answered then.
export async function runRoute(request: RunRouteRequest, scheduler: Scheduler, streams: RunStreams): Promise<boolean> {
  const path = actionPath(request.rest, (action) => Object.hasOwn(METHODS, action));
  if (path === null) return false;
  const { projectId, fid, action } = path;
  const { res } = request;
  if (!allows(res, request.method, METHODS[action] as string)) return true;
  const project = featureOf(request.home, projectId, fid);
  if (action === 'stream') openStream(res, streams, projectId, fid);
  else if (action === 'steps') sendSteps(res, project.path, fid, request.query);
  else sendJson(res, 202, { position: await scheduler.add(project, fid) });
  return true;
}
