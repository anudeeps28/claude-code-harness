// @vitest-environment node
// Every colour comes from docs/ui-design/tokens.css. That the build takes that file itself, not a copy, is
// in wiring.test.ts; that the window shows its values is in e2e/shell.spec.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lib = path.join(desktopDir, 'lib');
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const uncommented = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const NAMED = 'white|black|red|green|blue|gray|grey|orange|yellow|purple|violet|silver|navy|teal|pink|brown';

// The colours written into a source, not taken from a token.
function colours(source: string): string[] {
  const code = uncommented(source);
  const written = code.match(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g) ?? [];
  const named = [...code.matchAll(/\b(?:color|background|border|outline|fill|stroke|shadow|Color|Shadow)[A-Za-z-]*\s*[:=]\s*(["'{]?[^;{}\n]*)/g)]
    .flatMap((m) => m[1]!.match(new RegExp(`(?<![-\\w])(?:${NAMED})(?![-\\w])`, 'gi')) ?? []);
  return [...written, ...named];
}

const sources = () => (fs.readdirSync(lib, { recursive: true, encoding: 'utf8' }) as string[])
  .filter((f) => /\.(css|tsx?|html|svg)$/.test(f))
  .map((f) => f.replaceAll('\\', '/'));

test('no colour outside tokens.css (AC3)', () => {
  // The check can fail.
  for (const planted of ['a { color: #1F1F1F; }', 'a { background: rgba(0,0,0,.2) }', 'a { border: 1px solid red }',
    '<path fill="white" />', "style={{ color: 'black' }}"]) {
    expect(colours(planted), planted).not.toEqual([]);
  }
  expect(colours('a { color: var(--blue); border: 1px solid var(--redLine); background: transparent }')).toEqual([]);

  const files = sources();
  const found = files.flatMap((f) => colours(read(path.join(lib, f))).map((c) => `${f}: ${c}`));
  expect(found).toEqual([]);

  const tokens = read(path.resolve(desktopDir, '..', 'docs', 'ui-design', 'tokens.css'));
  const declared = new Set([...tokens.matchAll(/(--[A-Za-z0-9-]+)\s*:/g)].map((m) => m[1]!));
  const used = new Set(files.flatMap((f) => [...read(path.join(lib, f)).matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g)].map((m) => m[1]!)));
  // Companion: the shell's own styles are among what was searched; the rail has its own surface.
  expect([...used], 'the tokens the app uses').toEqual(expect.arrayContaining(['--bg', '--rail', '--line']));
  expect([...used].filter((name) => !declared.has(name)), 'used, but not in tokens.css').toEqual([]);
});
