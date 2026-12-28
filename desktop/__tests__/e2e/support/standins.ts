// What a test puts in the worker's place: other programs on its port, and a copy of the built app beside a
// worker that does what the test tells it to.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { healthBody, newSession, pathOf, writeKey } from '../../unit/support/prover.js';
import { desktopDir, removeDir, repoRoot, tempDir } from './world.js';

export interface Program { readonly port: number; readonly asked: string[]; readonly close: () => Promise<void> }

export async function program(
  status: number, type: string, body: string, headers: Record<string, string> = {},
): Promise<Program> {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(status, { ...headers, 'content-type': type }).end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, asked, close };
}

// A board with nothing on it, in the shape of worker/README.md's Interface.
const NONE = { needsYou: 0, upNext: 0, running: 0, inPr: 0, merged: 0, parked: 0 };
const EMPTY_BOARD = JSON.stringify({
  projects: [], all: { dot: 'done', open: 0, counts: NONE }, slots: { inUse: 0, total: 5 },
  columns: { needsYou: [], upNext: [], running: [], inPr: [], merged: [], parked: [] }, completed: [], counts: NONE, warnings: [],
});

const AS_THE_APP_IS_ANSWERED =
  { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' };

// Each of the stand-in workers below proves itself with the key of the home it is given, written there if absent.

// A worker that answers for its health and has no board.
export async function workerWithoutBoard(home: string) {
  const key = writeKey(home);
  const session = newSession();
  const server = http.createServer((req, res) => {
    const healthy = pathOf(req.url) === '/api/health';
    res.writeHead(healthy ? 200 : 404, AS_THE_APP_IS_ANSWERED)
      .end(healthy ? healthBody(req, key, session) : '{"error":"sample: no board here"}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, close };
}

// A worker as the screenshot command and Electron see it, which answers the window's own requests only after
// `delayMs`, or never. The window's requests are the ones a browser sends.
export async function workerSlowForWindow(home: string, delayMs: number | 'never') {
  const key = writeKey(home);
  const session = newSession();
  let answeredAt: number | undefined;
  const server = http.createServer((req, res) => {
    const answer = () => res.writeHead(200, AS_THE_APP_IS_ANSWERED)
      .end(req.url === '/api/board' ? EMPTY_BOARD : healthBody(req, key, session));
    if (!req.headers['user-agent']?.includes('Mozilla')) answer();
    else if (delayMs !== 'never') setTimeout(() => { answeredAt ??= Date.now(); answer(); }, delayMs);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, answeredAt: () => answeredAt, close };
}

// A worker that answers everyone, each request only after `delayMs`.
export async function slowWorker(home: string, delayMs: number) {
  const key = writeKey(home);
  const session = newSession();
  const server = http.createServer((req, res) => {
    setTimeout(() => res.writeHead(200,
      { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' })
      .end(healthBody(req, key, session)), delayMs);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, close };
}

// Like the real worker it makes <HARNESS_HOME>/token when there is none, and proves that it holds it.
// Its files in <HARNESS_HOME>/standin: "starts" gets one process id per start; "hold" delays the start line;
// "fail-at-start" makes a start fail; "stop-now" makes the running one stop by itself; "freeze" makes the
// running one stop answering while it lives on. It ends 1.5 s after its input closes, so an app that does
// not wait for it is seen, and after 2 minutes whatever happens. A frozen one whose input closes puts its
// id in "closed-while-frozen": it was still alive when it was given up.
const STAND_IN = `
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const dir = path.join(process.env.HARNESS_HOME, 'standin');
const has = (name) => fs.existsSync(path.join(dir, name));
fs.mkdirSync(dir, { recursive: true });
const tokenFile = path.join(process.env.HARNESS_HOME, 'token');
if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, randomBytes(32).toString('hex'));
const token = fs.readFileSync(tokenFile, 'utf8').trim();
const session = randomBytes(32).toString('hex');
fs.appendFileSync(path.join(dir, 'starts'), process.pid + '\\n');
const number = fs.readFileSync(path.join(dir, 'starts'), 'utf8').trim().split('\\n').length;
let frozen = false;
const ending = () => {
  if (frozen) fs.appendFileSync(path.join(dir, 'closed-while-frozen'), process.pid + '\\n');
  setTimeout(() => process.exit(0), 1500);
};
process.stdin.on('end', ending).on('error', ending).resume();
setTimeout(() => process.exit(2), 120000).unref();
// Printed as the worker prints the error that ends it: its marker line, then name, message and stack.
const fail = (line) => process.stderr.write(
  'harness-worker: ended by this error:\\n' + new Error(line).stack + '\\n', () => process.exit(1));
const listen = () => {
  const server = http.createServer((req, res) => {
    if (frozen) return;
    const asked = new URL(req.url, 'http://127.0.0.1');
    const challenge = asked.searchParams.get('challenge');
    const lines = ['harness-worker-proof', req.socket.localPort, session, challenge];
    const proof = challenge === null ? {}
      : { session, proof: createHmac('sha256', token).update(lines.join('\\n')).digest('hex') };
    const health = JSON.stringify({ ok: true, version: '0.1.0', ...proof });
    const body = { '/api/health': health, '/api/board': '${EMPTY_BOARD}' }[asked.pathname];
    res.writeHead(body ? 200 : 404,
      { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' });
    res.end(body ?? '{"error":"stand-in"}');
  });
  server.listen(Number(process.env.HARNESS_WORKER_PORT), '127.0.0.1', () => {
    console.log('worker listening on http://127.0.0.1:' + server.address().port);
  });
  setInterval(() => {
    if (has('freeze')) {
      fs.rmSync(path.join(dir, 'freeze'));
      frozen = true;
    }
    if (!has('stop-now')) return;
    fs.rmSync(path.join(dir, 'stop-now'));
    fail('stand-in: stopping by itself (' + number + ')');
  }, 100);
};
if (has('fail-at-start')) fail('stand-in: cannot go on (' + number + ')');
else {
  const wait = setInterval(() => { if (!has('hold')) { clearInterval(wait); listen(); } }, 100);
}
`;

export interface AppCopy {
  readonly appDir: string;
  // Puts the stand-in worker beside the app, as building the worker would.
  readonly addWorker: () => void;
  // Puts the built worker beside the app, inside a file that makes it end with an error when asked to.
  readonly addCrashingWorker: () => void;
  // Puts the built worker beside the app, inside a file that ends it when the test says "stop-now" and holds
  // back the next one while the test says "hold".
  readonly addHeldWorker: () => void;
  readonly remove: () => void;
}

// The built app in a folder of its own, with the stand-in as its worker, or with no worker at all.
export function copyApp(withWorker: boolean): AppCopy {
  const root = tempDir('harness-copy-');
  const appDir = path.join(root, 'desktop');
  fs.mkdirSync(appDir);
  fs.copyFileSync(path.join(desktopDir, 'package.json'), path.join(appDir, 'package.json'));
  for (const folder of ['main', 'renderer', 'worker-client']) {
    fs.cpSync(path.join(desktopDir, 'dist', folder), path.join(appDir, 'dist', folder), { recursive: true });
  }
  const addWorker = () => {
    const lib = path.join(root, 'worker', 'dist', 'lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(root, 'worker', 'package.json'), '{"type":"module","version":"0.1.0"}');
    fs.writeFileSync(path.join(lib, 'main.js'), STAND_IN);
  };
  const addAround = (wrapper: string) => {
    const built = path.join(repoRoot, 'worker', 'dist', 'lib');
    if (!fs.existsSync(path.join(built, 'main.js'))) throw new Error('the worker is not built');
    const lib = path.join(root, 'worker', 'dist', 'lib');
    fs.cpSync(built, lib, { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'worker', 'package.json'), path.join(root, 'worker', 'package.json'));
    fs.renameSync(path.join(lib, 'main.js'), path.join(lib, 'real-main.js'));
    fs.writeFileSync(path.join(lib, 'main.js'), wrapper);
  };
  const addCrashingWorker = () => addAround(CRASHING);
  const addHeldWorker = () => addAround(HELD);
  if (withWorker) addWorker();
  return { appDir, addWorker, addCrashingWorker, addHeldWorker, remove: () => removeDir(root) };
}

// Makes the worker under it end with the error that <HARNESS_HOME>/crash.json describes, once that file is
// there. "hanging" is a property of the error, which must be printed nowhere.
export function orderCrash(home: string, crash: { message: string; cause: string; hanging: string }): void {
  const file = path.join(home, 'crash.json');
  fs.writeFileSync(`${file}.part`, JSON.stringify(crash));
  fs.renameSync(`${file}.part`, file);
}

// What the crashing worker prints on standard error as it starts, which is part of no error.
export const CHATTER = 'chatter-that-is-part-of-no-error';

const CRASHING = `
import fs from 'node:fs';
import path from 'node:path';
const file = path.join(process.env.HARNESS_HOME, 'crash.json');
process.stderr.write('${CHATTER}\\n');
setInterval(() => {
  if (!fs.existsSync(file)) return;
  const crash = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(file);
  const error = new Error(crash.message, { cause: new Error(crash.cause) });
  error.output = crash.hanging;
  throw error;
}, 50).unref();
await import('./real-main.js');
`;

const HELD = `
import fs from 'node:fs';
import path from 'node:path';
const file = (name) => path.join(process.env.HARNESS_HOME, 'standin', name);
setInterval(() => {
  if (!fs.existsSync(file('stop-now'))) return;
  fs.rmSync(file('stop-now'));
  process.exit(1);
}, 100).unref();
while (fs.existsSync(file('hold'))) await new Promise((done) => setTimeout(done, 100));
await import('./real-main.js');
`;

export const control = (home: string) => {
  const dir = path.join(home, 'standin');
  fs.mkdirSync(dir, { recursive: true });
  return {
    set: (name: 'hold' | 'fail-at-start' | 'stop-now' | 'freeze') => fs.writeFileSync(path.join(dir, name), ''),
    unset: (name: 'hold' | 'fail-at-start') => fs.rmSync(path.join(dir, name), { force: true }),
    closedWhileFrozen: (): number[] => {
      const file = path.join(dir, 'closed-while-frozen');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(Number) : [];
    },
    starts: (): number[] => {
      const file = path.join(dir, 'starts');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(Number) : [];
    },
  };
};
