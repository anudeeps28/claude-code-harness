// @vitest-environment node
// The Start menu shortcut of the packaged app on Windows. Only Electron's two shortcut calls are stood in for,
// by a folder of shortcuts held in memory.
import path from 'node:path';
import { expect, test } from 'vitest';
import { keepShortcut, type ShortcutOptions } from '../../lib/main/windows-shortcut.js';

interface Details { readonly target: string; readonly appUserModelId?: string }

const APP_DATA = path.join('sample', 'AppData', 'Roaming');
const LINK = path.join(APP_DATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Harness.lnk');
const EXE = path.join('sample', 'apps', 'Harness', 'Harness.exe');
const APP_ID = 'dev.harness.desktop';

function startMenu(held: Readonly<Record<string, Details>> = {}, refuses = false) {
  const links = new Map(Object.entries(held));
  const shell = {
    // As Electron's: it throws when there is no such shortcut.
    readShortcutLink: (file: string) => {
      const found = links.get(file);
      if (found === undefined) throw new Error('Failed to read shortcut link');
      return { ...found };
    },
    writeShortcutLink: (file: string, operation: unknown, options?: unknown): boolean => {
      const details = (options ?? operation) as Details;
      const how = options === undefined ? 'create' : operation;
      if (refuses || (how === 'update' && !links.has(file))) return false;
      links.set(file, how === 'update' ? { ...links.get(file)!, ...details } : details);
      return true;
    },
  } as ShortcutOptions['shell'];
  return { links, shell };
}

function keep(shell: ShortcutOptions['shell'], more: Partial<ShortcutOptions> = {}) {
  const lines: string[] = [];
  keepShortcut({
    platform: 'win32', packaged: true, appData: APP_DATA, exe: EXE, appId: APP_ID, shell,
    log: (line) => lines.push(line), ...more,
  });
  return lines;
}

test('the packaged app on Windows writes its Start menu shortcut with the app id (AC5)', () => {
  const menu = startMenu();
  keep(menu.shell);
  expect([...menu.links.keys()]).toEqual([LINK]);
  expect(menu.links.get(LINK)).toMatchObject({ target: EXE, appUserModelId: APP_ID });
});

test('a shortcut to a folder the app has left is corrected (AC5)', () => {
  const menu = startMenu({ [LINK]: { target: path.join('sample', 'old', 'Harness.exe'), appUserModelId: APP_ID } });
  keep(menu.shell);
  expect(menu.links.get(LINK)).toMatchObject({ target: EXE, appUserModelId: APP_ID });
});

test('no shortcut on a Mac or from the repo (AC5)', () => {
  const mac = startMenu();
  keep(mac.shell, { platform: 'darwin' });
  const repo = startMenu();
  keep(repo.shell, { packaged: false });
  expect([mac.links.size, repo.links.size]).toEqual([0, 0]);
  // Companion: the same call for the packaged app on Windows does write one.
  const windows = startMenu();
  keep(windows.shell);
  expect(windows.links.size).toBe(1);
});

test('a shortcut Windows will not write is reported, and nothing is thrown (AC5)', () => {
  const menu = startMenu({}, true);
  const lines = keep(menu.shell);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/shortcut/i);
});

test('a shortcut of another app is left alone, and said once (AC5)', () => {
  for (const other of [
    { target: path.join('sample', 'other', 'Harness.exe'), appUserModelId: 'com.example.other' },
    { target: path.join('sample', 'other', 'tool.exe') },
  ]) {
    const menu = startMenu({ [LINK]: other });
    const lines = keep(menu.shell);
    expect(menu.links.get(LINK)).toEqual(other);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/shortcut/i);
  }
});

test('a shortcut with no app id to a Harness.exe is ours, and corrected (AC5)', () => {
  const menu = startMenu({ [LINK]: { target: path.join('sample', 'old', 'Harness.exe') } });
  keep(menu.shell);
  expect(menu.links.get(LINK)).toMatchObject({ target: EXE, appUserModelId: APP_ID });
});
