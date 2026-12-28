// The Changes tab: one row for each file of the branch with its counts, which opens to its diff (story
// 6j2VRX4JVGrRFvMR). `changes` is in the shape of the detail: files, the patch git prints, and whether it was cut.
import { cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tidy } from './support/board-worker.js';
import { runScreen } from './support/run-worker.js';
import { openSession, openTab, until, words } from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

const PATCH = [
  'diff --git a/src/meter.ts b/src/meter.ts', 'index 1111111..2222222 100644', '--- a/src/meter.ts', '+++ b/src/meter.ts',
  '@@ -1,3 +1,3 @@', ' export const unit = 1;', '-export const rounded = false;', '+export const rounded = true;',
  ' export const step = 5;',
  'diff --git a/logo.png b/logo.png', 'new file mode 100644', 'index 0000000..3333333',
  'Binary files /dev/null and b/logo.png differ',
  'diff --git a/page.html b/page.html', 'new file mode 100644', 'index 0000000..4444444', '--- /dev/null', '+++ b/page.html',
  '@@ -0,0 +1 @@', '+<img src=x onerror=window.patchRan=1><script>window.patchRan=1</script>',
  '',
].join('\n');

const FILES = [
  { path: 'src/meter.ts', added: 1, removed: 1 }, { path: 'logo.png', added: 0, removed: 0 },
  { path: 'page.html', added: 1, removed: 0 },
];

const changes = (more: Readonly<Record<string, unknown>> = {}) => ({ files: FILES, patch: PATCH, truncated: false, ...more });

const leaf = (text: string) => Array.from(runScreen().querySelectorAll('*'))
  .filter((e) => tidy(e.textContent).includes(text) && !Array.from(e.children).some((c) => tidy(c.textContent).includes(text)));

// The smallest part around the file's name that shows both its counts.
function rowOf(file: string): Element {
  let at: Element | null = leaf(file)[0] ?? null;
  expect(at, `a row for ${file}`).not.toBeNull();
  while (at !== null && !/\+\d/.test(at.textContent ?? '')) at = at.parentElement;
  return at!;
}

const openFile = (file: string) => fireEvent.click(leaf(file)[0]!);

test('one row per file with its counts, and each opens to its added and removed lines (AC5)', async () => {
  await openSession({ detail: { changes: changes() } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('src/meter.ts'));
  const row = tidy(rowOf('src/meter.ts').textContent);
  expect(row).toMatch(/\+1/);
  expect(row).toMatch(/[−-]1/);
  expect(row, 'the row is of one file').not.toContain('page.html');

  openFile('src/meter.ts');
  await until(() => expect(leaf('export const rounded = true;')).toHaveLength(1));
  const [added] = leaf('export const rounded = true;');
  const [removed] = leaf('export const rounded = false;');
  const [kept] = leaf('export const unit = 1;');
  expect(removed, 'the removed line').toBeDefined();
  const look = (element: Element) => `${element.className}|${element.parentElement!.className}`;
  expect(new Set([look(added!), look(removed!), look(kept!)]).size, 'added, removed and kept lines are drawn apart').toBe(3);

  openFile('logo.png');
  await until(() => expect(words()).toMatch(/binary/i));
});

test('HTML in a patch is shown as text and makes no element (AC7)', async () => {
  await openSession({ detail: { changes: changes() } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('page.html'));
  openFile('page.html');
  await until(() => expect(words()).toContain('<img src=x onerror=window.patchRan=1><script>window.patchRan=1</script>'));
  expect(runScreen().querySelectorAll('img, script')).toHaveLength(0);
});

test('a patch cut at 1 MB is said to be cut (AC5)', async () => {
  await openSession({ detail: { changes: changes({ truncated: true }) } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('src/meter.ts'));
  await until(() => expect(words()).toMatch(/1 MB/));
});

test('a patch that was not cut says nothing about 1 MB (AC5)', async () => {
  await openSession({ detail: { changes: changes() } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('src/meter.ts'));
  expect(words()).not.toMatch(/1 MB/);
});

test('with no changes to show it says why, and the screen lives on (AC5)', async () => {
  const why = 'branch feature/usage-work no longer exists';
  await openSession({ detail: { changes: null, warnings: [why] } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain(why));
  await openTab('Session');
  expect(within(runScreen()).getByRole('tab', { name: 'Session' }).getAttribute('aria-selected')).toBe('true');
});

const NO_NEWLINE = [
  'diff --git a/a.txt b/a.txt', 'index 1111111..2222222 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@',
  '-old words', '\\ No newline at end of file', '+new words', '\\ No newline at end of file', '',
].join('\n');

test('"No newline at end of file" is a note, not an added or removed line (AC5)', async () => {
  await openSession({ detail: { changes: changes({ patch: NO_NEWLINE, files: [{ path: 'a.txt', added: 1, removed: 1 }] }) } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('a.txt'));
  openFile('a.txt');
  await until(() => expect(leaf('new words')).toHaveLength(1));
  const notes = leaf('No newline at end of file');
  expect(notes, 'both notes are shown').toHaveLength(2);
  for (const note of notes) {
    const line = note.closest('.diff-line')!;
    expect(line.className).not.toMatch(/diff-(add|del)/);
    expect(line.textContent, 'no sign and no backslash').toBe('No newline at end of file');
  }
  expect(runScreen().querySelectorAll('.diff-add, .diff-del'), 'companion: the two changed lines').toHaveLength(2);
});

test('a binary file says "binary", not +0 and −0 (AC5)', async () => {
  await openSession({ detail: { changes: changes() } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('logo.png'));
  const row = tidy(leaf('logo.png')[0]!.closest('li')!.textContent);
  expect(row).toContain('binary');
  expect(row).not.toMatch(/[+−]0/);
});

test('a file whose diff was cut off shows no zero counts (AC5)', async () => {
  const files = [...FILES, { path: 'late.bin', added: 0, removed: 0 }];
  await openSession({ detail: { changes: changes({ files, truncated: true }) } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('late.bin'));
  expect(tidy(leaf('late.bin')[0]!.closest('li')!.textContent)).toBe('late.bin');
});

const rowText = (file: string) => tidy(leaf(file)[0]!.closest('li')!.textContent);

test("a patch cut inside a binary file's header gives that file no zero counts (AC5)", async () => {
  const patch = `${PATCH}diff --git a/late.bin b/late.bin\nnew file mode 100644\nindex 0000000..5555555\nBinary fi`;
  const files = [...FILES, { path: 'late.bin', added: 0, removed: 0 }];
  await openSession({ detail: { changes: changes({ files, patch, truncated: true }) } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('late.bin'));
  expect(rowText('late.bin')).toBe('late.bin');
  expect(rowText('src/meter.ts'), 'companion: the others keep their counts').toMatch(/\+1/);
});

test('a text file with no changed line keeps its counts in a whole patch (AC5)', async () => {
  const patch = `${PATCH}diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n`;
  const files = [...FILES, { path: 'run.sh', added: 0, removed: 0 }];
  await openSession({ detail: { changes: changes({ files, patch }) } }, closers);
  await openTab('Changes');
  await until(() => expect(words()).toContain('run.sh'));
  expect(rowText('run.sh')).toBe('run.sh+0−0');
});
