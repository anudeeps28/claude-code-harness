// Brings the app's window to the front, also when it is minimised or hidden.
import { app, type BrowserWindow } from 'electron';

export function bringToFront(window: BrowserWindow | undefined): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  // A Mac keeps another app in front unless this one is told to take its place.
  if (process.platform === 'darwin') app.focus({ steal: true });
}
