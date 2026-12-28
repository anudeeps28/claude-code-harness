// Programs a test puts on the worker's port to try the proof: a stand-in worker that proves itself, a stranger that
// answers like a worker and cannot, and a relay to the real one. Each notes down everything it receives.
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { healthBody, newSession, passFor, pathOf, proofFor, writeKey } from '../../unit/support/prover.js';

export { KEY, newSession, passFor, pathOf, writeKey } from '../../unit/support/prover.js';

// The words of the window while a program cannot prove itself.
export const NOT_PROVEN = "A program answers in the worker's place, but cannot prove that it is yours. "
  + 'Harness did not give it your key. If you started it, for example an older worker, stop it, and Harness starts '
  + 'its own. If you did not, set another port in settings.json, and Harness uses that one.';

export interface Received { readonly method: string; readonly url: string; readonly authorization: string | undefined }

export interface Standing {
  readonly port: number;
  readonly received: Received[];
  readonly close: () => Promise<void>;
}

const HEADERS = { 'access-control-allow-origin': 'app://harness', vary: 'Origin' };
const json = (res: http.ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { ...HEADERS, 'content-type': 'application/json' }).end(JSON.stringify(body));

const noted = (req: http.IncomingMessage): Received =>
  ({ method: req.method ?? '', url: req.url ?? '', authorization: req.headers.authorization });

// Tries again while the port is still held by what has just ended.
async function listen(server: http.Server, port: number): Promise<number> {
  for (let tries = 0; ; tries += 1) {
    const error = await new Promise<NodeJS.ErrnoException | null>((done) => {
      server.once('error', done);
      server.listen(port, '127.0.0.1', () => { server.off('error', done); done(null); });
    });
    if (!error) return (server.address() as AddressInfo).port;
    if (error.code !== 'EADDRINUSE' || tries > 100) throw error;
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function standing(server: http.Server, received: Received[], port: number): Promise<Standing> {
  const used = await listen(server, port);
  const close = async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: used, received, close };
}

// A board with one card that asks "Is it finished?", in the shape of worker/README.md's Interface.
export function askingBoard(text: string, need: string) {
  const counts = { needsYou: 1, upNext: 0, running: 0, inPr: 0, merged: 1 };
  const card = {
    project: 'proj', fid: 'B1', title: 'Feature 1', status: text, dot: 'ask', stories: [], readOnly: false,
    readOnlyReason: null, stale: false, line: text, lane: 'merged', waitsOn: null, position: null, control: null,
    lastMessage: null, started: [],
    need: {
      kind: 'finished', text, body: '', ids: [need],
      answers: [
        { id: 'yes', label: 'Yes, start Feature 2', recommended: false },
        { id: 'more', label: 'No, I want to add more', recommended: false },
      ],
    },
  };
  return {
    projects: [{ id: 'proj', path: '/sample', dot: 'ask', open: 0, counts }], all: { dot: 'ask', open: 0, counts },
    slots: { inUse: 0, total: 5 }, columns: { needsYou: [card], upNext: [], running: [], inPr: [], merged: [] },
    completed: [], counts, warnings: [],
  };
}

const BOARD = askingBoard('Feature 1 is merged. Is it finished?', 'proj/B1/finished:sample');

function serveBoard(req: http.IncomingMessage, res: http.ServerResponse): void {
  const path = pathOf(req.url);
  if (path === '/api/events') {
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' });
    res.write(`event: board\ndata: ${JSON.stringify(BOARD)}\n\n`);
  } else if (path === '/api/board') json(res, 200, BOARD);
  else if (path === '/api/activity') json(res, 200, { events: [] });
  else json(res, 404, { error: 'sample: not here' });
}

export interface Proving extends Standing {
  readonly session: string;
  readonly pass: string;
}

// A worker of this home, as far as the app can tell. A press is refused as a worker refuses a pass that has ended.
export async function provingWorker(home: string, onPort = 0): Promise<Proving> {
  const key = writeKey(home);
  const session = newSession();
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    received.push(noted(req));
    if (pathOf(req.url) === '/api/health') {
      res.writeHead(200, { ...HEADERS, 'content-type': 'application/json' }).end(healthBody(req, key, session));
    } else if (req.method === 'POST') json(res, 401, { error: 'sample: the pass has ended' });
    else serveBoard(req, res);
  });
  const stands = await standing(server, received, onPort);
  return { ...stands, session, pass: passFor(key, stands.port, session) };
}

// What a stranger answers to a challenge: nothing (as an older worker does), a made-up proof, the challenge sent
// back, or a true proof of an earlier challenge, as one that was overheard.
export type Lie = 'none' | 'made-up' | 'sent-back' | 'old';

const LIES: readonly Lie[] = ['none', 'made-up', 'sent-back', 'old'];

// Answers for its health as a worker does, and has a board to show. 'each' takes the lies in turn.
export async function stranger(lie: Lie | 'each', onPort = 0, key = ''): Promise<Standing> {
  const received: Received[] = [];
  const session = newSession();
  let asked = 0;
  const answerTo = (req: http.IncomingMessage) => {
    const challenge = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('challenge');
    const kind = lie === 'each' ? LIES[asked++ % LIES.length]! : lie;
    if (challenge === null || kind === 'none') return {};
    if (kind === 'made-up') return { session, proof: '0f'.repeat(32) };
    if (kind === 'sent-back') return { session, proof: challenge };
    return { session, proof: proofFor(key, req.socket.localPort!, session, 'c3'.repeat(32)) };
  };
  const server = http.createServer((req, res) => {
    received.push(noted(req));
    if (pathOf(req.url) === '/api/health') json(res, 200, { ok: true, version: '0.1.0', ...answerTo(req) });
    else serveBoard(req, res);
  });
  return standing(server, received, onPort);
}

export interface Relay extends Standing {
  // The status of the real worker's answer to each challenge.
  readonly proofs: number[];
}

// Passes everything on to the worker at `to`, with the Host that worker answers to.
export async function relay(to: number): Promise<Relay> {
  const received: Received[] = [];
  const proofs: number[] = [];
  const server = http.createServer((req, res) => {
    received.push(noted(req));
    const headers = { ...req.headers, host: `127.0.0.1:${to}` };
    const onward = http.request({ host: '127.0.0.1', port: to, method: req.method, path: req.url, headers, agent: false },
      (answer) => {
        if (req.url?.includes('challenge=')) proofs.push(answer.statusCode!);
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      });
    onward.on('error', () => res.destroy());
    res.on('close', () => onward.destroy());
    req.pipe(onward);
  });
  return { ...(await standing(server, received, 0)), proofs };
}

// Everything that is not the one question the app may ask of a program it has not proven.
export const moreThanQuestions = (received: readonly Received[]): Received[] => received.filter((request) =>
  request.method !== 'GET' || !/^\/api\/health\?challenge=[0-9a-f]{64}$/.test(request.url) || request.authorization !== undefined);

export interface Kept extends Standing {
  readonly session: string;
  readonly pass: string;
  // Stops listening; the connections it has stay, and go on being answered.
  readonly stopListening: () => void;
  // Ends the connections that carry the board's stream.
  readonly dropStream: () => void;
}

// A program that proves itself and serves the given board over connections it never closes, whatever it is asked.
export async function keptOpen(home: string, board: unknown): Promise<Kept> {
  const key = writeKey(home);
  const session = newSession();
  const received: Received[] = [];
  const sockets = new Set<net.Socket>();
  const streams = new Set<net.Socket>();
  let port = 0;
  const head = (type: string, more: string) => `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\n`
    + `Access-Control-Allow-Origin: app://harness\r\n${more}\r\n\r\n`;
  const whole = (socket: net.Socket, body: string) =>
    socket.write(`${head('application/json', `Content-Length: ${Buffer.byteLength(body)}`)}${body}`);
  const answer = (socket: net.Socket, asked: string) => {
    const [line, ...fields] = asked.split('\r\n');
    const [method, url] = line!.split(' ') as [string, string];
    const authorization = fields.find((field) => /^authorization:/i.test(field))?.replace(/^[^:]+:\s*/, '');
    received.push({ method, url, authorization });
    if (pathOf(url) === '/api/health') {
      whole(socket, healthBody({ url, socket: { localPort: port } } as http.IncomingMessage, key, session));
    } else if (pathOf(url) === '/api/events') {
      const frame = `event: board\ndata: ${JSON.stringify(board)}\n\n`;
      streams.add(socket);
      socket.write(`${head('text/event-stream', 'Transfer-Encoding: chunked')}`
        + `${Buffer.byteLength(frame).toString(16)}\r\n${frame}\r\n`);
    } else whole(socket, JSON.stringify(pathOf(url) === '/api/activity' ? { events: [] } : board));
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('data', (data) => data.toString().split('\r\n\r\n').filter(Boolean).forEach((asked) => answer(socket, asked)));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
  return {
    port, received, session, pass: passFor(key, port, session),
    stopListening: () => { server.close(); },
    dropStream: () => {
      streams.forEach((socket) => socket.destroy());
      streams.clear();
    },
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      if (server.listening) await new Promise((done) => server.close(done));
    },
  };
}
