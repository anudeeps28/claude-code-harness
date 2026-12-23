import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { buildBoard } from './board.js';
import { ID_PATTERN } from './common.js';
import type { Project } from './projects.js';
import { addProject, readProjects, removeProject, TRUST_NOTE } from './projects.js';
import { runRoute } from './run-routes.js';
import { createRunStreams } from './run-stream.js';
import type { RunStreams } from './run-stream.js';
import { cleanHistory } from './retention.js';
import { readHistoryDays } from './settings.js';
import { createSteps } from './steps.js';
import type { Steps } from './steps.js';
import { createRuns } from './runs.js';
import type { Runs } from './runs.js';
import { ensureToken, tokenMatches } from './token.js';
import { createEventHub } from './events.js';
import type { EventHub } from './events.js';
import { featureDetail } from './detail.js';
import { hookPlanSync, syncProject } from './plan-sync.js';
import { watchProjects } from './watch.js';
import type { ProjectWatcher } from './watch.js';

interface Live {
  readonly hub: EventHub;
  readonly watcher: ProjectWatcher;
  readonly runs: Runs;
  readonly streams: RunStreams;
  readonly steps: Steps;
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
// The last events get this long to leave. A fixed wait, not one for each client to have read them: a client that
// stops reading must not hold up the stop.
const FLUSH_MS = 50;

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
async function sendBoard(res: ServerResponse, home: string, query: URLSearchParams, runs: Runs): Promise<void> {
  let projects = readProjects(home);
  const id = query.get('project');
  if (id !== null) {
    if (!ID_PATTERN.test(id)) throw new HttpError(400, 'project must be a project id');
    projects = projects.filter((p) => p.id === id);
    if (projects.length === 0) throw new HttpError(404, `unknown project: ${id}`);
  }
  sendJson(res, 200, await buildBoard(projects, { now: new Date(), workerRuns: runs.ownedKeys(projects) }));
}

// GET /api/features/<project>/<fid>. The ids come from the raw request path (a URL parser would drop `..`) and are
// checked against the id pattern before anything is looked up or any path is built.
async function sendFeature(res: ServerResponse, home: string, rawPath: string, runs: Runs): Promise<void> {
  const parts = rawPath.slice(FEATURE_PREFIX.length).split('/').map((p) => decodeURIComponent(p));
  const [projectId, fid] = parts;
  if (parts.length !== 2 || !ID_PATTERN.test(projectId ?? '') || !ID_PATTERN.test(fid ?? '')) {
    throw new HttpError(400, 'the path must be /api/features/<project id>/<feature id>');
  }
  const project = readProjects(home).find((p) => p.id === projectId);
  if (project === undefined) throw new HttpError(404, `unknown project: ${projectId}`);
  sendJson(res, 200, await featureDetail(project, fid as string, runs.ownedKeys([project])));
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
    void syncProject(added);
  }
  sendJson(res, 201, { ...added, note: TRUST_NOTE });
}

function removeRoute(request: Request, live: Live): void {
  if (!allows(request, 'DELETE')) return;
  const id = decodeURIComponent(request.pathname.slice(PROJECT_PREFIX.length));
  removeProject(request.home, id);
  live.watcher.remove(id);
  request.res.writeHead(204);
  request.res.end();
}

async function featureRoutes(request: Request, live: Live): Promise<void> {
  const { res, home, method, rawPath, target } = request;
  const query = new URL(target, 'http://127.0.0.1').searchParams;
  if (await runRoute({ res, home, method, rest: rawPath.slice(FEATURE_PREFIX.length), query }, live.runs, live.streams)) return;
  if (allows(request, 'GET')) await sendFeature(res, home, rawPath, live.runs);
}

interface Server {
  readonly home: string;
  readonly version: string;
  readonly token: string;
  readonly live: Live;
}

async function route(req: IncomingMessage, res: ServerResponse, { home, version, token, live }: Server): Promise<void> {
  const request = parseRequest(req, res, home);
  const { pathname, rawPath } = request;
  if (pathname === '/api/health') {
    if (allows(request, 'GET')) sendJson(res, 200, { ok: true, version });
  } else if (!tokenMatches(req.headers.authorization, token)) {
    sendError(res, 401, 'the header Authorization: Bearer <token> is needed, with the token in the worker home');
  } else if (pathname === '/api/projects') {
    await projectsRoute(request, live);
  } else if (pathname === '/api/events') {
    if (allows(request, 'GET')) await openStream(res, live.hub);
  } else if (rawPath.startsWith(FEATURE_PREFIX)) {
    await featureRoutes(request, live);
  } else if (pathname === '/api/board') {
    if (allows(request, 'GET')) await sendBoard(res, home, new URL(request.target, 'http://127.0.0.1').searchParams, live.runs);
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

// Starts the watcher and the plan-version sync; returns what a caller needs to stop them.
function startLive(home: string): { readonly live: Live; readonly teardown: () => void } {
  let initial: readonly Project[] = [];
  try {
    initial = readProjects(home);
  } catch (error) {
    console.warn(`watch: projects cannot be read: ${(error as Error).message}`);
  }
  // The board the stream is built from asks the registry, which tells the stream of each start and end.
  const hub: EventHub = createEventHub({
    board: () => {
      const projects = readProjects(home);
      return buildBoard(projects, { now: new Date(), workerRuns: runs.ownedKeys(projects) });
    },
  });
  const streams = createRunStreams();
  const steps = createSteps(streams.step);
  const runs = createRuns({
    home,
    publish: streams.publish,
    recorder: steps.forRun,
    changed: (project, fid) => hub.notify({ project, relPath: `tasks/features/${fid}/` }),
  });
  const watcher = watchProjects(initial, (change) => hub.notify(change));
  // Plan versions (S20): one pass over every Feature now (edits made while the worker was off), then on each change.
  const stopPlanSync = hookPlanSync(watcher, () => {
    try {
      return readProjects(home);
    } catch {
      return [];
    }
  });
  for (const project of initial) void syncProject(project);
  return {
    live: { hub, watcher, runs, streams, steps },
    teardown: () => {
      stopPlanSync();
      watcher.close();
      hub.close();
      streams.close();
    },
  };
}

// Ends the runs first, so their last events still reach the clients.
async function closeServer(server: http.Server, live: Live, teardown: () => void): Promise<void> {
  await live.runs.stopAll();
  await live.steps.drain();
  teardown();
  await new Promise((resolve) => setTimeout(resolve, FLUSH_MS));
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
}

// Old history goes once per start. It runs beside the requests, and a failure stops nothing.
async function cleanUpHistory(home: string, runs: Runs): Promise<void> {
  try {
    const days = readHistoryDays(home);
    await cleanHistory({ projects: readProjects(home), days, active: runs.active });
  } catch (error) {
    console.warn(`history: nothing was cleaned up: ${(error as Error).message}`);
  }
}

export function startServer(options: { home: string; port: number }): Promise<RunningServer> {
  const version = packageVersion();
  const token = ensureToken(options.home);
  const { live, teardown } = startLive(options.home);
  const context: Server = { home: options.home, version, token, live };
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const refused = guard(req, (server.address() as AddressInfo).port);
      if (refused !== null) {
        sendError(res, 403, refused);
        return;
      }
      route(req, res, context).catch((error: unknown) => sendFailure(res, error));
    });
    server.once('error', (error) => {
      teardown();
      reject(error);
    });
    server.listen(options.port, LOOPBACK_HOST, () => {
      const port = (server.address() as AddressInfo).port;
      // Only now: a second worker that cannot listen must not end the first one's runs.
      const running = { url: `http://${LOOPBACK_HOST}:${port}`, port, close: () => closeServer(server, live, teardown) };
      live.runs.cleanUp().then(() => {
        resolve(running);
        // After the leftovers are ended, so that their Features count as idle.
        void cleanUpHistory(options.home, live.runs);
      }, reject);
    });
  });
}
