// What a test puts in the worker's place: other programs on its port, and a copy of the built app beside a
// worker that does what the test tells it to.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { desktopDir, removeDir, tempDir } from './world.js';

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

// A worker as the screenshot command and Electron see it, which answers the window's own requests only after
// `delayMs`, or never. The window's requests are the ones a browser sends.
export async function workerSlowForWindow(delayMs: number | 'never') {
  let answeredAt: number | undefined;
  const server = http.createServer((req, res) => {
    const answer = () => res.writeHead(200,
      { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' })
      .end('{"ok":true,"version":"0.1.0"}');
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
export async function slowWorker(delayMs: number) {
  const server = http.createServer((_req, res) => {
    setTimeout(() => res.writeHead(200,
      { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' })
      .end('{"ok":true,"version":"0.1.0"}'), delayMs);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { port: (server.address() as AddressInfo).port, close };
}

// Its files in <HARNESS_HOME>/standin: "starts" gets one process id per start; "hold" delays the start line;
// "fail-at-start" makes a start fail; "stop-now" makes the running one stop by itself; "freeze" makes the
// running one stop answering while it lives on. It ends 1.5 s after its input closes, so an app that does
// not wait for it is seen, and after 2 minutes whatever happens. A frozen one whose input closes puts its
// id in "closed-while-frozen": it was still alive when it was given up.
const STAND_IN = `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const dir = path.join(process.env.HARNESS_HOME, 'standin');
const has = (name) => fs.existsSync(path.join(dir, name));
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(dir, 'starts'), process.pid + '\\n');
const number = fs.readFileSync(path.join(dir, 'starts'), 'utf8').trim().split('\\n').length;
let frozen = false;
const ending = () => {
  if (frozen) fs.appendFileSync(path.join(dir, 'closed-while-frozen'), process.pid + '\\n');
  setTimeout(() => process.exit(0), 1500);
};
process.stdin.on('end', ending).on('error', ending).resume();
setTimeout(() => process.exit(2), 120000).unref();
const fail = (line) => process.stderr.write(line + '\\n', () => process.exit(1));
const listen = () => {
  const server = http.createServer((req, res) => {
    if (frozen) return;
    res.writeHead(req.url === '/api/health' ? 200 : 404,
      { 'content-type': 'application/json', 'access-control-allow-origin': 'app://harness', vary: 'Origin' });
    res.end(req.url === '/api/health' ? '{"ok":true,"version":"0.1.0"}' : '{"error":"stand-in"}');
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
  readonly remove: () => void;
}

// The built app in a folder of its own, with the stand-in as its worker, or with no worker at all.
export function copyApp(withWorker: boolean): AppCopy {
  const root = tempDir('harness-copy-');
  const appDir = path.join(root, 'desktop');
  fs.mkdirSync(appDir);
  fs.copyFileSync(path.join(desktopDir, 'package.json'), path.join(appDir, 'package.json'));
  for (const folder of ['main', 'renderer']) {
    fs.cpSync(path.join(desktopDir, 'dist', folder), path.join(appDir, 'dist', folder), { recursive: true });
  }
  const addWorker = () => {
    const lib = path.join(root, 'worker', 'dist', 'lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(root, 'worker', 'package.json'), '{"type":"module","version":"0.1.0"}');
    fs.writeFileSync(path.join(lib, 'main.js'), STAND_IN);
  };
  if (withWorker) addWorker();
  return { appDir, addWorker, remove: () => removeDir(root) };
}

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
