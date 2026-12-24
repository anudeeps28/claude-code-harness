import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { recentActivity } from './activity.js';
import { buildBoard } from './board.js';
import type { BoardOptions } from './board-types.js';
import { ID_PATTERN } from './common.js';
import type { Project } from './projects.js';
import { addProject, readProjects, removeProject } from './projects.js';
import { createEventHub } from './events.js';
import type { EventHub } from './events.js';
import { featureDetail } from './detail.js';
import { hookPlanSync, syncProject } from './plan-sync.js';
import { TASKS_ROOT_PATH, watchProjects } from './watch.js';
import type { ProjectWatcher } from './watch.js';
import { parseKnown } from './need-ids.js';

interface Live {
  // How many Features may build at once.
  readonly slots: number | undefined;
  readonly hub: EventHub;
  readonly watcher: ProjectWatcher;
}

export interface RunningServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const LOOPBACK_HOST = '127.0.0.1';
// The desktop app's page (ADR-0008): the one origin beside this server's own that is answered.
const APP_ORIGIN = 'app://harness';
const BODY_LIMIT = 64 * 1024;
// Room for the 200 ids of ?known= on the request line.
const HEADER_LIMIT = 128 * 1024;
const PROJECT_PREFIX = '/api/projects/';
const FEATURE_PREFIX = '/api/features/';

export function packageVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/lib/server.js: the package.json is two folders up.
  const manifest = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'package.json'), 'utf8')) as { version: string };
  return manifest.version;
}

// A request is refused unless its Host is this server's own loopback name, and its Origin, when sent, is that
// name too or the desktop app's.
function guard(req: IncomingMessage, port: number): string | null {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes((req.headers.host ?? '').toLowerCase())) return 'Host is not a loopback address of this worker';
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== APP_ORIGIN && !hosts.map((h) => `http://${h}`).includes(origin.toLowerCase())) {
    return 'Origin is not a loopback address of this worker';
  }
  return null;
}

// Set before anything is answered, so that errors and the stream carry them too.
function letAppRead(req: IncomingMessage, res: ServerResponse): void {
  if (req.headers.origin !== APP_ORIGIN) return;
  res.setHeader('access-control-allow-origin', APP_ORIGIN);
  res.setHeader('vary', 'Origin');
}

// No run registry yet: every run is read-only ("started in a terminal").
function boardOptions(slots: number | undefined): BoardOptions {
  return { now: new Date(), workerRuns: new Set(), ...(slots === undefined ? {} : { slots }) };
}

// ?project=<id> is checked against the id pattern before it is compared to the registered projects. `id` is null
// when all projects are asked for.
function askedFor(home: string, query: URLSearchParams): { readonly projects: readonly Project[]; readonly id: string | null } {
  const projects = readProjects(home);
  const id = query.get('project');
  if (id !== null) {
    if (!ID_PATTERN.test(id)) throw new HttpError(400, 'project must be a project id');
    if (!projects.some((p) => p.id === id)) throw new HttpError(404, `unknown project: ${id}`);
  }
  return { projects, id };
}

async function sendBoard(res: ServerResponse, home: string, slots: number | undefined, query: URLSearchParams): Promise<void> {
  const { projects, id } = askedFor(home, query);
  sendJson(res, 200, await buildBoard(projects, { ...boardOptions(slots), ...(id === null ? {} : { only: id }) }));
}

function sendActivity(res: ServerResponse, home: string, query: URLSearchParams): void {
  const { projects, id } = askedFor(home, query);
  sendJson(res, 200, { events: recentActivity(projects.filter((p) => id === null || p.id === id)) });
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

async function openStream(res: ServerResponse, hub: EventHub, query: URLSearchParams): Promise<void> {
  // Refused before the stream's headers are sent.
  const known = parseKnown(query.get('known'));
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  try {
    await hub.addClient(res, known);
  } catch (error) {
    console.error(error);
    res.end();
  }
}

interface Request {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly home: string;
  readonly method: string;
  readonly target: string;
  readonly pathname: string;
  readonly rawPath: string;
}

// True when the method is allowed; otherwise the 405 is already sent.
function allows(request: Request, ...methods: string[]): boolean {
  if (methods.includes(request.method)) return true;
  request.res.setHeader('allow', methods.join(', '));
  sendError(request.res, 405, `method ${request.method} is not allowed here`);
  return false;
}

function parseRequest(req: IncomingMessage, res: ServerResponse, home: string): Request {
  const method = req.method ?? 'GET';
  const target = req.url ?? '/';
  if (!target.startsWith('/') || target.startsWith('//')) throw new HttpError(400, 'request target must be an absolute path');
  let pathname: string;
  try {
    pathname = new URL(target, 'http://127.0.0.1').pathname;
  } catch {
    throw new HttpError(400, 'request target is not a valid URL path');
  }
  return { req, res, home, method, target, pathname, rawPath: target.split('?')[0] as string };
}

const queryOf = (request: Request): URLSearchParams => new URL(request.target, 'http://127.0.0.1').searchParams;

async function projectsRoute(request: Request, live: Live): Promise<void> {
  if (!allows(request, 'GET', 'POST')) return;
  const { req, res, home } = request;
  if (request.method === 'GET') return sendJson(res, 200, readProjects(home));
  const body = (await readJsonBody(req, BODY_LIMIT)) as { path?: unknown } | null;
  const before = readProjects(home);
  const after = addProject(home, body?.path as string);
  const added = after.find((p) => !before.some((b) => b.id === p.id));
  if (added !== undefined) {
    live.watcher.add(added);
    live.hub.notify({ project: added.id, relPath: TASKS_ROOT_PATH });
    void syncProject(added);
  }
  sendJson(res, 201, added);
}

function removeRoute(request: Request, live: Live): void {
  if (!allows(request, 'DELETE')) return;
  const id = decodeURIComponent(request.pathname.slice(PROJECT_PREFIX.length));
  removeProject(request.home, id);
  live.watcher.remove(id);
  live.hub.notify({ project: id, relPath: TASKS_ROOT_PATH });
  request.res.writeHead(204);
  request.res.end();
}

async function route(req: IncomingMessage, res: ServerResponse, home: string, version: string, live: Live): Promise<void> {
  const request = parseRequest(req, res, home);
  const { pathname, rawPath } = request;
  if (pathname === '/api/health') {
    if (allows(request, 'GET')) sendJson(res, 200, { ok: true, version });
  } else if (pathname === '/api/projects') {
    await projectsRoute(request, live);
  } else if (pathname === '/api/events') {
    if (allows(request, 'GET')) await openStream(res, live.hub, queryOf(request));
  } else if (rawPath.startsWith(FEATURE_PREFIX)) {
    if (allows(request, 'GET')) await sendFeature(res, home, rawPath);
  } else if (pathname === '/api/board') {
    if (allows(request, 'GET')) await sendBoard(res, home, live.slots, queryOf(request));
  } else if (pathname === '/api/activity') {
    if (allows(request, 'GET')) sendActivity(res, home, queryOf(request));
  } else if (pathname.startsWith(PROJECT_PREFIX) && pathname.length > PROJECT_PREFIX.length) {
    removeRoute(request, live);
  } else {
    sendError(res, 404, `no such route: ${pathname}`);
  }
}

function sendFailure(res: ServerResponse, error: unknown): void {
  if (error instanceof HttpError) sendError(res, error.status, error.message);
  else if (error instanceof URIError) sendError(res, 400, 'bad URL encoding');
  else {
    console.error(error);
    sendError(res, 500, 'internal error');
  }
}

interface ServerOptions {
  readonly home: string;
  readonly slots?: number;
  // The watcher's, for tests; see WatchOptions.
  readonly catchUpMs?: readonly number[];
}

// Starts the watcher and the plan-version sync; returns what a caller needs to stop them.
function startLive(options: ServerOptions, hub: EventHub): { readonly live: Live; readonly teardown: () => void } {
  let initial: readonly Project[] = [];
  try {
    initial = readProjects(options.home);
  } catch (error) {
    console.warn(`watch: projects cannot be read: ${(error as Error).message}`);
  }
  const watching = options.catchUpMs === undefined ? {} : { catchUpMs: options.catchUpMs };
  const watcher = watchProjects(initial, (change) => hub.notify(change), watching);
  // Plan versions (S20): one pass over every Feature now (edits made while the worker was off), then on each change.
  const stopPlanSync = hookPlanSync(watcher, () => {
    try {
      return readProjects(options.home);
    } catch {
      return [];
    }
  });
  for (const project of initial) void syncProject(project);
  return {
    live: { hub, watcher, slots: options.slots },
    teardown: () => {
      stopPlanSync();
      watcher.close();
      hub.close();
    },
  };
}

export function startServer(options: ServerOptions & { port: number }): Promise<RunningServer> {
  const version = packageVersion();
  const hub = createEventHub({ board: () => buildBoard(readProjects(options.home), boardOptions(options.slots)) });
  const { live, teardown } = startLive(options, hub);
  return new Promise((resolve, reject) => {
    const server = http.createServer({ maxHeaderSize: HEADER_LIMIT }, (req, res) => {
      letAppRead(req, res);
      const refused = guard(req, (server.address() as AddressInfo).port);
      if (refused !== null) {
        sendError(res, 403, refused);
        return;
      }
      route(req, res, options.home, version, live).catch((error: unknown) => sendFailure(res, error));
    });
    server.once('error', (error) => {
      teardown();
      reject(error);
    });
    server.listen(options.port, LOOPBACK_HOST, () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://${LOOPBACK_HOST}:${port}`,
        port,
        close: () =>
          new Promise<void>((done) => {
            teardown();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
