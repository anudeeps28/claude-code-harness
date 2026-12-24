'use strict';

// The managed block in a project's .gitignore. Everything outside it is the person's and keeps its bytes and line
// endings, so the file is read and written as latin1: one character per byte, whatever its encoding is.

const fs = require('node:fs');
const path = require('node:path');

const asBytes = (text) => Buffer.from(text, 'utf8').toString('latin1');
const START = asBytes('# >>> claude-code-harness managed — do not edit inside this block >>>');
const END = asBytes('# <<< claude-code-harness managed <<<');
const ENTRIES = [
  'tasks/issues/',
  'tasks/todo.md',
  'tasks/lessons.md',
  'tasks/pr-queue.md',
  'tasks/flags-and-notes.md',
  'tasks/people.md',
  'tasks/admin.md',
  'tasks/tracker-config.md',
  'tasks/sprint*.md',
  'tasks/stories/',
  'tasks/features/',
  'tasks/sessions*.jsonl*',
  'tasks/metrics*.jsonl*',
  // Throwaway prototype scratch — the /prototype skill deletes losing candidates
  // after a winner is picked, so these are never meant to be tracked.
  '_prototype/',
  // Transient skill handoffs — overwritten each session, not permanent records.
  // grill-summary.md: /grill-me and /wayfinder Decide→Define hand-off (repo root).
  // operator-state.md: chief-operator agent state, rewritten every session.
  'grill-summary.md',
  'operator-state.md',
];

// The last end marker with a start marker above it, and the nearest start marker above that. A start marker whose
// end is gone is no block: what follows it can be the person's. Null when there is no block.
function findBlock(lines) {
  const is = (marker) => (line) => line.trim() === marker;
  for (let end = lines.findLastIndex(is(END)); end > 0; end = lines.slice(0, end).findLastIndex(is(END))) {
    const start = lines.slice(0, end).findLastIndex(is(START));
    if (start !== -1) return { start, end };
  }
  return null;
}

/**
 * The text with the current block in it, in place of the old one or at the end. The person's own lines inside the
 * old block move out below it and are returned as `moved`.
 */
function withBlock(text, entries = ENTRIES) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const block = [START, ...entries, END];
  const lines = text.split(/\r?\n/);
  const old = findBlock(lines);
  if (!old) {
    const gap = text === '' ? '' : text.endsWith('\n') ? eol : `${eol}${eol}`;
    return { text: `${text}${gap}${block.join(eol)}${eol}`, moved: [] };
  }
  const known = new Set(entries);
  const moved = lines.slice(old.start + 1, old.end).filter((line) => line.trim() && !known.has(line.trim()) && line.trim() !== START);
  // The pieces around the block as they are, their line endings with them.
  const pieces = text.split(/(?<=\n)/);
  const lastEol = /\r?\n$/.exec(pieces[old.end])?.[0] || (moved.length ? eol : '');
  return {
    text: [...pieces.slice(0, old.start), [...block, ...moved].join(eol), lastEol, ...pieces.slice(old.end + 1)].join(''),
    moved,
  };
}

function writeManagedGitignore(projectDir, { dryRun = false } = {}) {
  const file = path.join(projectDir, '.gitignore');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '';
  const { text, moved } = withBlock(old);
  if (moved.length) {
    const names = moved.map((line) => Buffer.from(line.trim(), 'latin1').toString('utf8')).join(', ');
    console.log(`  ${dryRun ? 'Would move' : 'Moved'} your own lines out of the managed .gitignore block, to below it: ${names}`);
  }
  if (dryRun) return;
  if (text !== old) fs.writeFileSync(file, text, 'latin1');
  console.log('  Wrote managed .gitignore block');
}

module.exports = { writeManagedGitignore };
