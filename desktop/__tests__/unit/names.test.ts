// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(desktopDir, ...parts), 'utf8').replace(/\r\n/g, '\n');
const FORBIDDEN = /claude[\s_-]*code|anthropic/i;

test("the app is named Harness, with the H mark's icons and no other product's name (AC1)", () => {
  const pkg = JSON.parse(read('package.json')) as Record<string, unknown>;
  const builder = read('electron-builder.yml');
  expect(pkg['productName']).toBe('Harness');
  expect(builder).toMatch(/^productName: Harness$/m);
  expect(builder).toMatch(/^appId: dev\.harness\.desktop$/m);

  expect(FORBIDDEN.test('Claude Code desktop'), 'companion: the pattern catches the name').toBe(true);
  const names = [pkg['name'], pkg['productName'], pkg['description'], pkg['author'], builder, read('lib', 'renderer', 'index.html')];
  expect(names.filter((n) => FORBIDDEN.test(String(n)))).toEqual([]);

  const icons: [string, string][] = [['icon.png', '89504e47'], ['icon.icns', '69636e73'], ['icon.ico', '00000100']];
  for (const [name, magic] of icons) {
    const file = path.join(desktopDir, 'lib', 'icon', name);
    expect(fs.existsSync(file), `lib/icon/${name} exists`).toBe(true);
    expect(fs.readFileSync(file).subarray(0, 4).toString('hex'), name).toBe(magic);
  }
  // The packaged app carries them, not Electron's default icon.
  expect(builder).toContain('lib/icon/icon.icns');
  expect(builder).toContain('lib/icon/icon.ico');
});
