// POST /api/features/<project>/<fid>/start, and GET .../stream and .../steps.
import type { ServerResponse } from 'node:http';
import { ID_PATTERN } from './common.js';
import { checkedFolder } from './feature-file.js';
import { HttpError, sendError, sendJson } from './http-json.js';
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

// False when the path is not one of the three run routes; nothing has been answered then.
export async function runRoute(request: RunRouteRequest, scheduler: Scheduler, streams: RunStreams): Promise<boolean> {
  const parts = request.rest.split('/').map((p) => decodeURIComponent(p));
  const [projectId = '', fid = '', action = ''] = parts;
  const method = parts.length === 3 && Object.hasOwn(METHODS, action) ? METHODS[action] : undefined;
  if (method === undefined) return false;
  const { res } = request;
  if (request.method !== method) {
    res.setHeader('allow', method);
    sendError(res, 405, `method ${request.method} is not allowed here`);
    return true;
  }
  const project = featureOf(request.home, projectId, fid);
  if (action === 'stream') openStream(res, streams, projectId, fid);
  else if (action === 'steps') sendSteps(res, project.path, fid, request.query);
  else sendJson(res, 202, { position: await scheduler.add(project, fid) });
  return true;
}
