// A page of steps is read from where the page before it ended, not from the start of a file of many megabytes
// (lib/steps-file.ts).
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSteps } from '../lib/steps-file.js';
import type { StepPage } from '../lib/steps-file.js';
import { cleanup, tempDir } from './helpers.js';

const line = (n: number, said = 'x'): string => `${JSON.stringify({ v: 1, n, result: said.repeat(1000) })}\n`;
const lines = (from: number, to: number, said?: string): string =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i, said)).join('');

function feature(text: string) {
  const project = tempDir('worker-pages-');
  const folder = path.join(project, 'tasks', 'features', 'F1');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'steps.jsonl');
  fs.writeFileSync(file, text);
  return { project, file, read: (after: number, limit = 100): StepPage => readSteps(project, 'F1', after, limit) };
}

const numbers = ({ steps }: StepPage): readonly number[] => steps.map((s) => (s as { n: number }).n);
const range = (from: number, to: number): readonly number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// The bytes read from disk while `work` runs.
function bytesRead(t: TestContext, work: () => void): number {
  const real = fs.readSync;
  let total = 0;
  const spy = t.mock.method(fs, 'readSync', ((...args: Parameters<typeof real>) => {
    const read = real(...args);
    total += read;
    return read;
  }) as typeof real);
  work();
  spy.mock.restore();
  return total;
}

test('the next page reads on from where the last one ended, and answers the same', (t) => {
  const { project, file, read } = feature(lines(1, 2000));
  try {
    const size = fs.statSync(file).size;
    let after = 0;
    const seen: number[] = [];
    const total = bytesRead(t, () => {
      for (;;) {
        const page = read(after);
        seen.push(...numbers(page));
        assert.equal(page.total, 2000);
        if (page.next === null) break;
        after = page.next;
      }
    });
    assert.deepEqual(seen, range(1, 2000), 'twenty pages, nothing twice and nothing left out');
    // The first page counts the whole file once; after that each page reads its own part, and a chunk or so more.
    assert.ok(total < 5 * size, `${total} bytes read for a file of ${size}`);

    fs.appendFileSync(file, lines(2001, 2003));
    const more = read(2000);
    assert.deepEqual([numbers(more), more.total, more.next], [[2001, 2002, 2003], 2003, null]);
  } finally {
    cleanup(project);
  }
});

test('a file that shrank or was replaced, and a page asked from another place, are read from the start', () => {
  const { project, file, read } = feature(lines(1, 300));
  try {
    assert.deepEqual([numbers(read(0)), read(0).next], [range(1, 100), 100]);
    assert.deepEqual(numbers(read(100)), range(101, 200));
    assert.deepEqual(numbers(read(50, 3)), [51, 52, 53], 'another place');
    assert.deepEqual(numbers(read(0, 2)), [1, 2]);

    assert.equal(read(0).next, 100);
    fs.writeFileSync(file, lines(101, 105));
    assert.deepEqual([numbers(read(100)), read(100).total], [range(101, 105), 5], 'it shrank');

    fs.writeFileSync(file, lines(1, 300));
    assert.equal(read(0).next, 100);
    // Another file of the same name, longer, with other numbers where the old ones were.
    fs.writeFileSync(`${file}.new`, lines(101, 500, 'y'));
    fs.renameSync(`${file}.new`, file);
    const after = read(100);
    assert.deepEqual([numbers(after), after.total], [range(101, 200), 400], 'it was replaced');
  } finally {
    cleanup(project);
  }
});
