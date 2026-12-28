// @vitest-environment node
// Data reaches the page only over the worker's HTTP API: no Electron channel, one caller of fetch, and
// after "#" only what Electron may say. That worker-client/ uses nothing outside itself is in
// worker-client.test.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const lib = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib');
const code = (file: string) => fs.readFileSync(path.join(lib, file), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const filesIn = (folder: string) => (fs.readdirSync(path.join(lib, folder), { recursive: true, encoding: 'utf8' }) as string[])
  .filter((f) => /\.(tsx?|html)$/.test(f))
  .map((f) => `${folder}/${f.replaceAll('\\', '/')}`);

const CHANNEL = /ipcMain|ipcRenderer|contextBridge|\bpreload\b|executeJavaScript|postMessage|webContents\s*\.\s*send\b|MessageChannel/;
const CALLS = /(?<![\w$.])fetch\s*\(|\b(?:window|globalThis|self)\s*\.\s*fetch\b|XMLHttpRequest|\bWebSocket\b|\bEventSource\b|sendBeacon/;

test('no preload, no message channel, fetch only in worker-client (AC2)', () => {
  // The checks can fail.
  expect(CHANNEL.test("webPreferences: { preload: 'x.js' }")).toBe(true);
  expect(CALLS.test('await fetch(url)')).toBe(true);

  const files = [...filesIn('main'), ...filesIn('renderer')];
  expect(files, 'companion: the sources are there').toEqual(expect.arrayContaining(['main/main.ts', 'renderer/App.tsx']));
  expect(files.filter((f) => CHANNEL.test(code(f)))).toEqual([]);
  const callers = [...files, ...filesIn('worker-client')].filter((f) => CALLS.test(code(f)));
  // The health check of Electron's main process (main/worker-probe.ts) uses node:http, not fetch.
  // client.ts asks, and stream.ts reads the event stream.
  expect(callers.sort()).toEqual(['worker-client/client.ts', 'worker-client/stream.ts']);

  const main = code('main/main.ts');
  const told = [
    ...[...main.matchAll(/new URLSearchParams\(\{([^}]*)\}/g)].flatMap((m) => [...m[1]!.matchAll(/(\w+)\s*:/g)].map((k) => k[1]!)),
    ...[...main.matchAll(/parts\.(?:set|append)\(\s*'([^']+)'/g)].map((m) => m[1]!),
  ];
  console.log('the values the page is given:', told.join(', '));
  // Those of the connection, and after a click on a notification the one card's name.
  expect([...told].sort()).toEqual(['card', 'error', 'log', 'reason', 'state', 'worker']);
  // Only main.ts gives the page an address.
  expect(files.filter((f) => /\bloadURL\b|\bloadFile\b/.test(code(f)))).toEqual(['main/main.ts']);
});
