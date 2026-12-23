import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Waits } from './agents/claude.js';
import { allows, HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { buildBoard } from './board.js';
import type { BoardCard } from './board-types.js';
import { controlRoute } from './control-routes.js';
import { createGateRoutes } from './gate-routes.js';
import { entryOf, readRuns } from './runs-file.js';
import { ID_PATTERN } from './common.js';
import type { Project } from './projects.js';
import { addProject, readProjects, removeProject, TRUST_NOTE } from './projects.js';
import { dropWaitingLookups, keepMergedAnswersFor } from './merged-prs.js';
import { queueRoute } from './queue-routes.js';
import { featureOf, runRoute } from './run-routes.js';
import { createScheduler } from './scheduler.js';
import { endTrees } from './spawn.js';
import type { Scheduler } from './scheduler.js';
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
  readonly scheduler: Scheduler;
  readonly gates: ReturnType<typeof createGateRoutes>;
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
async function sendBoard(res: ServerResponse, home: string, query: URLSearchParams, { runs, scheduler }: Live): Promise<void> {
  let projects = readProjects(home);
  const id = query.get('project');
  if (id !== null) {
    if (!ID_PATTERN.test(id)) throw new HttpError(400, 'project must be a project id');
    projects = projects.filter((p) => p.id === id);
    if (projects.length === 0) throw new HttpError(404, `unknown project: ${id}`);
  }
  sendJson(res, 200, await buildBoard(projects, { now: new Date(), workerRuns: runs.ownedKeys(projects), upNext: scheduler.view(), live: runs.views() }));
}

// GET /api/features/<project>/<fid>. The ids come from the raw request path (a URL parser would drop `..`) and are
// checked against the id pattern before anything is looked up or any path is built.
async function sendFeature(res: ServerResponse, home: string, rawPath: string, runs: Runs): Promise<void> {
  const parts = rawPath.slice(FEATURE_PREFIX.length).split('/').map((p) => decodeURIComponent(p));
  const [projectId, fid] = parts;
  if (parts.length !== 2 || !ID_PATTERN.test(projectId ?? '') || !ID_PATTERN.test(fid ?? '')) {
    throw new HttpError(400, 'the path must be /api/features/<project id>/<feature id>');
  }
  // A Feature with no folder is let through: featureDetail answers its 404.
  const project = featureOf(home, projectId as string, fid as string, () => true);
  const context = runs.contextUsed(project.id, fid as string);
  const saved = entryOf(readRuns(home), { project: project.id, fid: fid as string });
  sendJson(res, 200, await featureDetail(project, fid as string, runs.ownedKeys([project]), context, saved));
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
  if (!allows(request.res, request.method, 'GET', 'POST')) return;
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
  if (!allows(request.res, request.method, 'DELETE')) return;
  const id = decodeURIComponent(request.pathname.slice(PROJECT_PREFIX.length));
  live.runs.removeIfIdle(id, () => removeProject(request.home, id));
  live.watcher.remove(id);
  try {
    live.scheduler.drop(id);
  } catch (error) {
    // The project is removed; its entries stay, and are never started.
    console.warn(`up next: the entries of ${id} were not dropped: ${(error as Error).message}`);
  }
  request.res.writeHead(204);
  request.res.end();
}

async function featureRoutes(request: Request, live: Live): Promise<void> {
  const { res, home, method, rawPath, target } = request;
  const query = new URL(target, 'http://127.0.0.1').searchParams;
  const asked = { res, home, method, rest: rawPath.slice(FEATURE_PREFIX.length), query };
  if (await runRoute(asked, live.scheduler, live.streams)) return;
  if (await live.gates(asked, request.req)) return;
  if (await controlRoute(asked, { runs: live.runs, card: (project, fid) => cardOf(live, project, fid) })) return;
  if (allows(res, method, 'GET')) await sendFeature(res, home, rawPath, live.runs);
}

async function cardOf({ runs, scheduler }: Live, project: Project, fid: string): Promise<BoardCard | undefined> {
  const board = await buildBoard([project], { now: new Date(), workerRuns: runs.ownedKeys([project]), upNext: scheduler.view(), live: runs.views() });
  return [...Object.values(board.columns).flat(), ...board.completed].find((card) => card.fid === fid);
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
    if (allows(res, request.method, 'GET')) sendJson(res, 200, { ok: true, version });
  } else if (!tokenMatches(req.headers.authorization, token)) {
    sendError(res, 401, 'the header Authorization: Bearer <token> is needed, with the token in the worker home');
  } else if (pathname === '/api/projects') {
    await projectsRoute(request, live);
  } else if (pathname === '/api/events') {
    if (allows(res, request.method, 'GET')) await openStream(res, live.hub);
  } else if (rawPath.startsWith(FEATURE_PREFIX)) {
    await featureRoutes(request, live);
  } else if (pathname === '/api/board') {
    if (allows(res, request.method, 'GET')) await sendBoard(res, home, new URL(request.target, 'http://127.0.0.1').searchParams, live);
  } else if (pathname === '/api/queue') {
    await queueRoute(request, live.scheduler, BODY_LIMIT);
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

// The parts of the live worker the runs work with. The scheduler and the watcher are made after the runs, so each is
// asked for when it is needed.
interface Around {
  readonly streams: RunStreams;
  readonly steps: Steps;
  // The Feature's card may have changed.
  readonly changed: (project: string, fid: string) => void;
  readonly scheduler: () => Scheduler;
  readonly watcher: () => ProjectWatcher;
}

function workerRuns(home: string, timings: Timings, { streams, steps, changed, scheduler, watcher }: Around): Runs {
  return createRuns({
    home,
    publish: streams.publish,
    recorder: steps.forRun,
    changed: (project, fid) => {
      changed(project, fid);
      scheduler().wake();
    },
    // A run that ended may have freed a slot.
    ended: () => scheduler().runEnded(),
    subscribe: (listener) => watcher().subscribe(listener),
    ...(timings.waits === undefined ? {} : { waits: timings.waits }),
    ...(timings.watchdogMs === undefined ? {} : { watchdogMs: timings.watchdogMs }),
    ...(timings.gateMs === undefined ? {} : { gateMs: timings.gateMs }),
  });
}

// Starts the watcher and the plan-version sync; returns what a caller needs to stop them.
function startLive(home: string, timings: Timings): { readonly live: Live; readonly teardown: () => void } {
  if (timings.mergeKeptMs !== undefined) keepMergedAnswersFor(timings.mergeKeptMs);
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
      return buildBoard(projects, { now: new Date(), workerRuns: runs.ownedKeys(projects), upNext: scheduler.view(), live: runs.views() });
    },
  });
  const streams = createRunStreams();
  const steps = createSteps(streams.step);
  const changed = (project: string, fid: string): void => hub.notify({ project, relPath: `tasks/features/${fid}/` });
  const runs: Runs = workerRuns(home, timings, { streams, steps, changed, scheduler: () => scheduler, watcher: () => watcher });
  const scheduler: Scheduler = createScheduler({ home, runs, changed, ...(timings.tickMs === undefined ? {} : { tickMs: timings.tickMs }) });
  const watcher = watchProjects(initial, (change) => {
    hub.notify(change);
    scheduler.wake();
  });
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
    live: { hub, watcher, runs, scheduler, gates: createGateRoutes({ home, runs, scheduler }, BODY_LIMIT), streams, steps },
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
  // First, so that the ends of the runs start nothing. It is closed at once, so ending the scripts that are on,
  // which it may be waiting for, starts nothing either.
  const scheduled = live.scheduler.stop();
  // Before the scripts are ended, so that no waiting lookup takes the turn of one of them.
  dropWaitingLookups();
  await endTrees();
  await scheduled;
  await live.runs.stopAll();
  await live.steps.drain();
  teardown();
  await new Promise((resolve) => setTimeout(resolve, FLUSH_MS));
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
  // A request that was still being answered may have started a lookup since.
  dropWaitingLookups();
  await endTrees();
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

// The waits a test shortens. None of them is a setting of the person's.
export interface Timings {
  // How long an answer of the merge check is kept, and how often Up next looks again.
  readonly mergeKeptMs?: number;
  readonly tickMs?: number;
  // How long a run's input stays open after its last turn.
  readonly waits?: Waits;
  // How long a run may go without a new step, instead of the setting `watchdogMinutes`.
  readonly watchdogMs?: number;
  // How long a planning run whose turn goes on is left after the plan gate was shown.
  readonly gateMs?: number;
}

export function startServer(options: { home: string; port: number; timings?: Timings }): Promise<RunningServer> {
  const version = packageVersion();
  const token = ensureToken(options.home);
  const { live, teardown } = startLive(options.home, options.timings ?? {});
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
        live.scheduler.start();
        // After the leftovers are ended, so that their Features count as idle.
        void cleanUpHistory(options.home, live.runs);
      }, reject);
    });
  });
}
