// Which requests of the page Electron lets through: the app's own address and the worker's current one.
import { APP_ORIGIN } from './app-origin.js';

export function mayRequest(url: string, workerAddress: string | null): boolean {
  let asked: URL;
  try {
    asked = new URL(url);
  } catch {
    return false;
  }
  if (asked.username !== '' || asked.password !== '') return false;
  // Node gives a scheme of its own no origin, so the two parts are compared.
  if (`${asked.protocol}//${asked.host}` === APP_ORIGIN) return true;
  // An origin leaves out port 80, so the worker's address is read the same way.
  return workerAddress !== null && asked.origin === new URL(workerAddress).origin;
}
