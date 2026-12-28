import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Waits } from './agents/claude.js';
import { allows, HttpError, readJsonBody, sendError, sendJson } from './http-json.js';
import { recentActivity } from './activity.js';
import { buildBoard } from './board.js';
import { keepPrAnswersIn } from './branch-prs.js';
import type { Board, BoardCard } from './board-types.js';
import { controlRoute } from './control-routes.js';
import { keepFinishedIn } from './finished-file.js';
import { createFinishedRoutes } from './finished-routes.js';
import { createGateRoutes } from './gate-routes.js';
import { entryOf, readRuns } from './runs-file.js';
import { readingsOnce } from './proof.js';
import { proveEnded } from './slots.js';
import { ID_PATTERN } from './common.js';
import { passOf, proofOf } from './key-proof.js';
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
import { featureDetail, percentOf } from './detail.js';
import { hookPlanSync, syncProject } from './plan-sync.js';
import { TASKS_ROOT_PATH, watchProjects } from './watch.js';
import type { ProjectWatcher } from './watch.js';
import { parseKnown } from './need-ids.js';

interface Live {
  readonly hub: EventHub;
  readonly watcher: ProjectWatcher;
  readonly runs: Runs;
  readonly scheduler: Scheduler;
  readonly gates: ReturnType<typeof createGateRoutes>;
  readonly finished: ReturnType<typeof createFinishedRoutes>;
  readonly streams: RunStreams;
  readonly steps: Steps;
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
const CHALLENGE = /^[0-9a-f]{64}$/i;
const PROJECT_PREFIX = '/api/projects/';
const FEATURE_PREFIX = '/api/features/';
// The last events get this long to leave. A fixed wait, not one for each client to have read them: a client that
// stops reading must not hold up the stop.
const FLUSH_MS = 50;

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

// The board as it is now, with what the worker knows of its own runs and of Up next.
async function liveBoard(home: string, projects: readonly Project[], { runs, scheduler }: Pick<Live, 'runs' | 'scheduler'>,
  { only, of }: { readonly only?: string; readonly of?: string } = {}): Promise<Board> {
  // One reading of each project's branches for the runs and the cards.
  const readings = readingsOnce();
  // Before the slots are counted: a Feature merged since its run ended holds none.
  const saved = readRuns(home);
  await proveEnded(home, projects, of === undefined ? saved : saved.filter((run) => run.fid === of), readings);
  return buildBoard(projects, {
    readings, now: new Date(), workerRuns: runs.ownedKeys(projects), upNext: scheduler.view(), live: runs.views(),
    ...(only === undefined ? {} : { only }), ...(of === undefined ? {} : { of }),
  });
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

async function sendBoard(res: ServerResponse, home: string, query: URLSearchParams, live: Live): Promise<void> {
  const { projects, id } = askedFor(home, query);
  sendJson(res, 200, await liveBoard(home, projects, live, id === null ? {} : { only: id }));
}

function sendActivity(res: ServerResponse, home: string, query: URLSearchParams): void {
  const { projects, id } = askedFor(home, query);
  sendJson(res, 200, { events: recentActivity(projects.filter((p) => id === null || p.id === id)) });
}

// GET /api/features/<project>/<fid>. The ids come from the raw request path (a URL parser would drop `..`) and are
// checked against the id pattern before anything is looked up or any path is built.
async function sendFeature(res: ServerResponse, home: string, rawPath: string, live: Pick<Live, 'runs' | 'scheduler'>): Promise<void> {
  const { runs, scheduler } = live;
  const parts = rawPath.slice(FEATURE_PREFIX.length).split('/').map((p) => decodeURIComponent(p));
  const [projectId, fid] = parts;
  if (parts.length !== 2 || !ID_PATTERN.test(projectId ?? '') || !ID_PATTERN.test(fid ?? '')) {
    throw new HttpError(400, 'the path must be /api/features/<project id>/<feature id>');
  }
  // A Feature with no folder is let through: featureDetail answers its 404.
  const project = featureOf(home, projectId as string, fid as string, () => true);
  const context = runs.contextUsed(project.id, fid as string);
  const saved = entryOf(readRuns(home), { project: project.id, fid: fid as string });
  // The board's own card, which also does the proving the board does, so that both give one answer; of this Feature only.
  const card = await cardOf(home, live, project, fid as string, true);
  const { planning, controls, starting, stopped, resumes } = scheduler.view();
  const signs = { planning, controls, starting, stopped, live: runs.views() };
  sendJson(res, 200, await featureDetail(project, fid as string, {
    workerRuns: runs.ownedKeys([project]), context, saved, signs, card,
    resumes: resumes.has(`${project.id}/${fid}`), atWork: runs.atWork(project.id, fid as string),
  }));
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
  if (!allows(request.res, request.method, 'GET', 'POST')) return;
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
  sendJson(res, 201, { ...added, note: TRUST_NOTE });
}

function removeRoute(request: Request, live: Live): void {
  if (!allows(request.res, request.method, 'DELETE')) return;
  const id = decodeURIComponent(request.pathname.slice(PROJECT_PREFIX.length));
  live.runs.removeIfIdle(id, () => removeProject(request.home, id));
  live.watcher.remove(id);
  live.hub.notify({ project: id, relPath: TASKS_ROOT_PATH });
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
  const { res, home, method, rawPath } = request;
  const asked = { res, home, method, rest: rawPath.slice(FEATURE_PREFIX.length), query: queryOf(request) };
  if (await runRoute(asked, live.scheduler, live.streams)) return;
  if (await live.gates(asked, request.req)) return;
  const changed = (project: string, fid: string): void => live.hub.notify({ project, relPath: `tasks/features/${fid}/` });
  const card = (project: Project, fid: string) => cardOf(home, live, project, fid);
  if (await live.finished(asked, { scheduler: live.scheduler, card, changed })) return;
  if (await controlRoute(asked, { runs: live.runs, card: (project, fid) => cardOf(home, live, project, fid) })) return;
  if (allows(res, method, 'GET')) await sendFeature(res, home, rawPath, live);
}

// `alone`: look at no more Features than this one's card needs.
async function cardOf(
  home: string, live: Pick<Live, 'runs' | 'scheduler'>, project: Project, fid: string, alone = false,
): Promise<BoardCard | undefined> {
  const board = await liveBoard(home, [project], live, alone ? { of: fid } : {});
  return [...Object.values(board.columns).flat(), ...board.completed].find((card) => card.fid === fid);
}

interface Server {
  readonly home: string;
  readonly version: string;
  readonly token: string;
  readonly live: Live;
  // The port listened on, this run's session, and the pass made from the two.
  readonly port: number;
  readonly session: string;
  readonly pass: string;
}

// GET /api/health. With a challenge it also proves that this worker holds the token, which it does not send.
function sendHealth(res: ServerResponse, query: URLSearchParams, { version, token, port, session }: Server): void {
  const asked = query.getAll('challenge');
  const plain = { ok: true, version };
  if (asked.length === 0) return sendJson(res, 200, plain);
  const [challenge] = asked;
  if (asked.length !== 1 || !CHALLENGE.test(challenge as string)) {
    throw new HttpError(400, 'challenge must be 64 hex characters, given once');
  }
  sendJson(res, 200, { ...plain, session, proof: proofOf(token, port, session, challenge as string) });
}

async function route(req: IncomingMessage, res: ServerResponse, server: Server): Promise<void> {
  const { home, token, pass, live } = server;
  const request = parseRequest(req, res, home);
  const { pathname, rawPath } = request;
  if (pathname === '/api/health') {
    if (allows(res, request.method, 'GET')) sendHealth(res, queryOf(request), server);
  } else if (!tokenMatches(req.headers.authorization, token, pass)) {
    sendError(res, 401, 'the header Authorization: Bearer <token> is needed, with the token in the worker home');
  } else if (pathname === '/api/projects') {
    await projectsRoute(request, live);
  } else if (pathname === '/api/events') {
    if (allows(res, request.method, 'GET')) await openStream(res, live.hub, queryOf(request));
  } else if (rawPath.startsWith(FEATURE_PREFIX)) {
    await featureRoutes(request, live);
  } else if (pathname === '/api/board') {
    if (allows(res, request.method, 'GET')) await sendBoard(res, home, queryOf(request), live);
  } else if (pathname === '/api/activity') {
    if (allows(res, request.method, 'GET')) sendActivity(res, home, queryOf(request));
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
    board: () => liveBoard(home, readProjects(home), { runs, scheduler }),
    projects: () => readProjects(home),
    context: (project, fid) => {
      const used = runs.contextUsed(project, fid);
      return used === null ? null : percentOf(used);
    },
    atWork: (project, fid) => (runs.atWork(project, fid) ?? []).map(({ agentId }) => agentId).join(','),
  });
  keepPrAnswersIn(home);
  keepFinishedIn(home);
  const streams = createRunStreams();
  const steps = createSteps(streams.step);
  const changed = (project: string, fid: string): void => hub.notify({ project, relPath: `tasks/features/${fid}/` });
  const runs: Runs = workerRuns(home, timings, { streams, steps, changed, scheduler: () => scheduler, watcher: () => watcher });
  const scheduler: Scheduler = createScheduler({ home, runs, changed, ...(timings.tickMs === undefined ? {} : { tickMs: timings.tickMs }) });
  const watcher = watchProjects(initial, (change) => {
    hub.notify(change);
    scheduler.wake();
  }, timings.catchUpMs === undefined ? {} : { catchUpMs: timings.catchUpMs });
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
    live: {
      hub, watcher, runs, scheduler, gates: createGateRoutes({ home, runs, scheduler }, BODY_LIMIT), finished: createFinishedRoutes(), streams, steps,
    },
    teardown: () => {
      stopPlanSync();
      watcher.close();
      hub.close();
      keepPrAnswersIn(null);
      keepFinishedIn(null);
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
  // The watcher's; see WatchOptions.
  readonly catchUpMs?: readonly number[];
}

export function startServer(options: { home: string; port: number; timings?: Timings }): Promise<RunningServer> {
  const version = packageVersion();
  const token = ensureToken(options.home);
  const { live, teardown } = startLive(options.home, options.timings ?? {});
  const session = randomBytes(32).toString('hex');
  // Made once the port is known, which is before any request comes in.
  let context: Server;
  return new Promise((resolve, reject) => {
    const server = http.createServer({ maxHeaderSize: HEADER_LIMIT }, (req, res) => {
      letAppRead(req, res);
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
      context = { home: options.home, version, token, live, port, session, pass: passOf(token, port, session) };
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
