// @vitest-environment node
// Every declared name, listed exactly; the forbidden words and the icons are in names.test.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(desktopDir, ...parts), 'utf8').replace(/\r\n/g, '\n');
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);

test('the name is Harness everywhere it is declared (AC5)', () => {
  const pkg = JSON.parse(read('package.json')) as Record<string, string>;
  const builder = read('electron-builder.yml');
  const names = {
    'package name': [pkg['name']],
    productName: [pkg['productName'], ...all(builder, /^\s*productName:\s*(.+)$/gm)],
    appId: all(builder, /^appId:\s*(.+)$/gm),
    'window title': all(read('lib', 'main', 'main.ts'), /\btitle:\s*'([^']*)'/g),
    'page title': all(read('lib', 'renderer', 'index.html'), /<title>([^<]*)<\/title>/g),
    // Without one of these the packaged file is named after productName.
    'packaged file name': all(builder, /^\s*(?:artifactName|executableName|shortcutName):\s*(.+)$/gm),
  };
  console.log('the declared names:', JSON.stringify(names));
  expect(names).toEqual({
    'package name': ['harness-desktop'],
    productName: ['Harness', 'Harness'],
    appId: ['dev.harness.desktop'],
    'window title': ['Harness'],
    'page title': ['Harness'],
    'packaged file name': [],
  });
});
