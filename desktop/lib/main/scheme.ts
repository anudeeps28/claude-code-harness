// The app's own address, app://harness/, which serves the built page and nothing outside its folder.
import { protocol } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ORIGIN } from './app-origin.js';

export { APP_ORIGIN };

const pageDir = fileURLToPath(new URL('../renderer', import.meta.url));

const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  'connect-src http://127.0.0.1:*',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const notFound = () => new Response('Not found', { status: 404 });

// The file an address names, or null when it is not this app's or climbs out of the page's folder.
function fileFor(address: string): string | null {
  const url = new URL(address);
  if (`${url.protocol}//${url.host}` !== APP_ORIGIN) return null;
  let asked: string;
  try {
    asked = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const file = path.join(pageDir, asked === '/' ? 'index.html' : asked);
  return file.startsWith(pageDir + path.sep) ? file : null;
}

async function serve(request: Request): Promise<Response> {
  const file = fileFor(request.url);
  if (file === null) return notFound();
  try {
    return new Response(new Uint8Array(await readFile(file)), {
      headers: {
        'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'content-security-policy': POLICY,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'EISDIR') console.error(`cannot read ${file}: ${String(error)}`);
    return notFound();
  }
}

// Electron takes this only before it is ready.
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

export function serveScheme(): void {
  protocol.handle('app', serve);
}
