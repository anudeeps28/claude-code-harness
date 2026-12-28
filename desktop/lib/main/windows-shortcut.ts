// The Start menu shortcut Windows asks for before it shows notifications. There is no installer, so the
// packaged app writes it itself, and corrects it when the app was moved.
import type { Shell } from 'electron';
import path from 'node:path';

export interface ShortcutOptions {
  readonly platform: NodeJS.Platform;
  readonly packaged: boolean;
  // Electron's app.getPath('appData').
  readonly appData: string;
  // The running program's file.
  readonly exe: string;
  readonly appId: string;
  readonly shell: Pick<Shell, 'readShortcutLink' | 'writeShortcutLink'>;
  // One line on the app's standard output.
  readonly log: (line: string) => void;
}

// The shortcut as it is; undefined when there is none, which Electron reports by throwing.
function held(shell: ShortcutOptions['shell'], link: string) {
  try {
    return shell.readShortcutLink(link);
  } catch {
    return undefined;
  }
}

// Ours carries our app id; one with none is ours when it starts a program of our name.
const isOurs = (now: { readonly target: string; readonly appUserModelId?: string }, appId: string): boolean =>
  (now.appUserModelId ? now.appUserModelId === appId : path.win32.basename(now.target).toLowerCase() === 'harness.exe');

export function keepShortcut({ platform, packaged, appData, exe, appId, shell, log }: ShortcutOptions): void {
  if (platform !== 'win32' || !packaged) return;
  const link = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Harness.lnk');
  const now = held(shell, link);
  if (now?.target === exe && now.appUserModelId === appId) return;
  if (now !== undefined && !isOurs(now, appId)) {
    log(`another program's Start menu shortcut is at ${link} and was left alone, so Windows may show no notifications`);
    return;
  }
  const failed = 'the Start menu shortcut was not written, so Windows may show no notifications';
  try {
    const how = now === undefined ? 'create' : 'replace';
    if (!shell.writeShortcutLink(link, how, { target: exe, appUserModelId: appId })) log(`${failed}: ${link}`);
  } catch (error) {
    log(`${failed}: ${String(error)}`);
  }
}
