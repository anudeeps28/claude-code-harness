// The app's entry: one locked-down window on app://harness/.
import { app, BrowserWindow, session } from 'electron';
import { APP_ORIGIN, registerScheme, serveScheme } from './scheme.js';

const isOwnAddress = (address: string) => address.startsWith(`${APP_ORIGIN}/`);

function refuseEveryPermission(): void {
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler(() => false);
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => {
    if (!isOwnAddress(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!isOwnAddress(event.url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

async function openWindow(): Promise<void> {
  const window = new BrowserWindow({
    title: 'Harness',
    width: 1280,
    height: 800,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.once('ready-to-show', () => window.show());
  await window.loadURL(`${APP_ORIGIN}/`);
}

registerScheme();
app.on('window-all-closed', () => app.quit());
app.whenReady()
  .then(() => {
    refuseEveryPermission();
    serveScheme();
    return openWindow();
  })
  .catch((error: unknown) => {
    console.error(`Harness could not open its window: ${String(error)}`);
    app.exit(1);
  });
