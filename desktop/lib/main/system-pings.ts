// Electron's side of the pings: the system's notifications, and on Windows what it asks for before it shows one.
import { app, Notification, shell } from 'electron';
import { createPings, type Pings } from './pings.js';
import { keepShortcut } from './windows-shortcut.js';

// The same as appId of electron-builder.yml.
const APP_ID = 'dev.harness.desktop';

const log = (line: string) => console.log(line);

export function createSystemPings(open: (card: string) => void, key: () => string | null): Pings {
  if (process.platform === 'win32') {
    // From the repo the program is Electron's own, which Windows knows by its file.
    app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);
    keepShortcut({
      platform: process.platform, packaged: app.isPackaged, appData: app.getPath('appData'), exe: process.execPath,
      appId: APP_ID, shell, log,
    });
  }
  return createPings({
    create: (words) => {
      if (!Notification.isSupported()) throw new Error('this system has no notifications');
      return new Notification({ ...words });
    },
    open,
    log,
    key,
  });
}
