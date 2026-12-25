// Which requests of the page Electron lets through: the app's own address and the worker's current one.
import { APP_ORIGIN } from './app-origin.js';

function parsed(url: string): URL | null {
  try {
    const asked = new URL(url);
    return asked.username === '' && asked.password === '' ? asked : null;
  } catch {
    return null;
  }
}

// An origin leaves out port 80, so the worker's address is read the same way.
export function isWorkerRequest(url: string, workerAddress: string | null): boolean {
  return workerAddress !== null && parsed(url)?.origin === new URL(workerAddress).origin;
}

export function mayRequest(url: string, workerAddress: string | null): boolean {
  const asked = parsed(url);
  if (asked === null) return false;
  // Node gives a scheme of its own no origin, so the two parts are compared.
  return `${asked.protocol}//${asked.host}` === APP_ORIGIN || isWorkerRequest(url, workerAddress);
}
