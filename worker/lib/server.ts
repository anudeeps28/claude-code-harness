import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { buildBoard } from './board.js';
import { ID_PATTERN } from './board-files.js';
import type { Project } from './projects.js';
import { addProject, readProjects, removeProject } from './projects.js';
import { createEventHub } from './events.js';
import type { EventHub } from './events.js';
import { featureDetail } from './detail.js';
import { hookPlanSync, syncProject } from './plan-sync.js';
import { watchProjects } from './watch.js';
import type { ProjectWatcher } from './watch.js';

interface Live {
  readonly hub: EventHub;
  readonly watcher: ProjectWatcher;
}

export interface RunningServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const LOOPBACK_HOST = '127.0.0.1';
const BODY_LIMIT = 64 * 1024;
const PROJECT_PREFIX = '/api/projects/';
const FEATURE_PREFIX = '/api/features/';

function packageVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/lib/server.js: the package.json is two folders up.
  const manifest = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'package.json'), 'utf8')) as { version: string };
  return manifest.version;
}

// A request is refused unless its Host (and Origin, when sent) is this server's own loopback name.
function guard(req: IncomingMessage, port: number): string | null {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes((req.headers.host ?? '').toLowerCase())) return 'Host is not a loopback address of this worker';
  const origin = req.headers.origin;
  if (origin !== undefined && !hosts.map((h) => `http://${h}`).includes(origin.toLowerCase())) {
    return 'Origin is not a loopback address of this worker';
  }
  return null;
}

// ?project=<id> is checked against the id pattern before it is compared to the registered projects.
async function sendBoard(res: ServerResponse, home: string, query: URLSearchParams): Promise<void> {
  let projects = readProjects(home);
  const id = query.get('project');
  if (id !== null) {
    if (!ID_PATTERN.test(id)) throw new HttpError(400, 'project must be a project id');
    projects = projects.filter((p) => p.id === id);
    if (projects.length === 0) throw new HttpError(404, `unknown project: ${id}`);
  }
  // No run registry yet: every run is read-only ("started in a terminal").
  sendJson(res, 200, await buildBoard(projects, { now: new Date(), workerRuns: new Set() }));
}

// GET /api/features/<project>/<fid>. The ids come from the raw request path (a URL parser would drop `..`) and are
// checked against the id pattern before anything is looked up or any path is built.
async function sendFeature(res: ServerResponse, home: string, rawPath: string): Promise<void> {
  const parts = rawPath.slice(FEATURE_PREFIX.length).split('/').map((p) => decodeURIComponent(p));
  const [projectId, fid] = parts;
  if (parts.length !== 2 || !ID_PATTERN.test(projectId ?? '') || !ID_PATTERN.test(fid ?? '')) {
    throw new HttpError(400, 'the path must be /api/features/<project id>/<feature id>');
  }
  const project = readProjects(home).find((p) => p.id === projectId);
  if (project === undefined) throw new HttpError(404, `unknown project: ${projectId}`);
  sendJson(res, 200, await featureDetail(project, fid as string));
}

async function openStream(res: ServerResponse, hub: EventHub): Promise<void> {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  try {
    await hub.addClient(res);
  } catch (error) {
    console.error(error);
    res.end();
  }
}

async function route(req: IncomingMessage, res: ServerResponse, home: string, version: string, live: Live): Promise<void> {
  const method = req.method ?? 'GET';
  const target = req.url ?? '/';
  if (!target.startsWith('/') || target.startsWith('//')) throw new HttpError(400, 'request target must be an absolute path');
  let pathname: string;
  try {
    pathname = new URL(target, 'http://127.0.0.1').pathname;
  } catch {
    throw new HttpError(400, 'request target is not a valid URL path');
  }
  const rawPath = target.split('?')[0] as string;
  const allow = (...methods: string[]) => {
    if (methods.includes(method)) return true;
    res.setHeader('allow', methods.join(', '));
    sendError(res, 405, `method ${method} is not allowed here`);
    return false;
  };
  if (pathname === '/api/health') {
    if (allow('GET')) sendJson(res, 200, { ok: true, version });
  } else if (pathname === '/api/projects') {
    if (!allow('GET', 'POST')) return;
    if (method === 'GET') {
      sendJson(res, 200, readProjects(home));
      return;
    }
    const body = (await readJsonBody(req, BODY_LIMIT)) as { path?: unknown } | null;
    const before = readProjects(home);
    const after = addProject(home, body?.path as string);
    const added = after.find((p) => !before.some((b) => b.id === p.id));
    if (added !== undefined) {
      live.watcher.add(added);
      void syncProject(added);
    }
    sendJson(res, 201, added);
  } else if (pathname === '/api/events') {
    if (allow('GET')) await openStream(res, live.hub);
  } else if (rawPath.startsWith(FEATURE_PREFIX)) {
    if (allow('GET')) await sendFeature(res, home, rawPath);
  } else if (pathname === '/api/board') {
    if (!allow('GET')) return;
    await sendBoard(res, home, new URL(target, 'http://127.0.0.1').searchParams);
  } else if (pathname.startsWith(PROJECT_PREFIX) && pathname.length > PROJECT_PREFIX.length) {
    if (!allow('DELETE')) return;
    const id = decodeURIComponent(pathname.slice(PROJECT_PREFIX.length));
    removeProject(home, id);
    live.watcher.remove(id);
    res.writeHead(204);
    res.end();
  } else {
    sendError(res, 404, `no such route: ${pathname}`);
  }
}

export function startServer(options: { home: string; port: number }): Promise<RunningServer> {
  const version = packageVersion();
  const hub = createEventHub({ board: () => buildBoard(readProjects(options.home), { now: new Date(), workerRuns: new Set() }) });
  let initial: readonly Project[] = [];
  try {
    initial = readProjects(options.home);
  } catch (error) {
    console.warn(`watch: projects cannot be read: ${(error as Error).message}`);
  }
  const watcher = watchProjects(initial, (change) => hub.notify(change));
  // Plan versions (S20): one pass over every Feature now (edits made while the worker was off), then on each change.
  const stopPlanSync = hookPlanSync(watcher, () => {
    try {
      return readProjects(options.home);
    } catch {
      return [];
    }
  });
  for (const project of initial) void syncProject(project);
  const live: Live = { hub, watcher };
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const refused = guard(req, (server.address() as AddressInfo).port);
      if (refused !== null) {
        sendError(res, 403, refused);
        return;
      }
      route(req, res, options.home, version, live).catch((error: unknown) => {
        if (error instanceof HttpError) sendError(res, error.status, error.message);
        else if (error instanceof URIError) sendError(res, 400, 'bad URL encoding');
        else {
          console.error(error);
          sendError(res, 500, 'internal error');
        }
      });
    });
    server.once('error', (error) => {
      stopPlanSync();
      watcher.close();
      hub.close();
      reject(error);
    });
    server.listen(options.port, LOOPBACK_HOST, () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://${LOOPBACK_HOST}:${port}`,
        port,
        close: () =>
          new Promise<void>((done) => {
            stopPlanSync();
            watcher.close();
            hub.close();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
