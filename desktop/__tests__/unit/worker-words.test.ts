// @vitest-environment node
// The app reads some states out of the worker's sentences. Those words are the worker's Interface block's: a word it
// stops listing fails here (P11).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { WORKER_WORDS } from '../../lib/renderer/shared/worker-words.js';

const readme = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'worker', 'README.md');

// The `## Interface` block alone, as far as the next heading.
function interfaceBlock(text: string): string {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('## Interface');
  const end = lines.findIndex((line, at) => at > start && /^(## |# |---)/.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

// Whether the block quotes `word` as a sentence of a card, or as a part of one before what follows it.
const listed = (block: string, word: string): boolean => [...block.matchAll(/"([^"\n]*)"/g)]
  .some(([, quoted]) => quoted!.split(' · ').some((part) => part === word || part.startsWith(`${word} `)));

test("the worker's words the app reads are those of the worker's Interface (P11)", () => {
  // The check can fail.
  expect(listed('a card reads "Paused by the run · holds a slot"', 'Stopped before it finished')).toBe(false);
  expect(listed('a slot is held, and it holds a slot from then on', 'holds a slot'), 'not quoted').toBe(false);
  expect(listed('or "Ready · holds a slot"', 'holds a slot')).toBe(true);

  const block = interfaceBlock(fs.readFileSync(readme, 'utf8'));
  const words = Object.values(WORKER_WORDS);
  expect(words.length, 'there are words').toBeGreaterThan(3);
  expect(words.filter((word) => !listed(block, word))).toEqual([]);
});
