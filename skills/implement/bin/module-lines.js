#!/usr/bin/env node
// module-lines.js — checks that every "## Story #<sid>" section of a plan carries the four module
// lines (rules/modules.md, "The plan names the modules"), none blank, and says what the plan gate must
// show: each non-"none" Interface changes, New dependencies and Never-breaks at risk line, and a story
// that touches more than three modules.
//
// Usage: node module-lines.js check <plan.md> [--story <sid>] [--context <CONTEXT.md>]
//   --story <sid>      check only that story's section; a missing section is a problem
//   --context <file>   the architecture map (default: the CONTEXT.md found above the plan, else the cwd's)
//
// Prints, one per line:
//   story <sid>: "<label>" is missing | is blank — write the change or "none"      (exit 1)
//   ask: story <sid>: <label> — <value>                                            (exit 0)
//   split: story <sid> touches <n> modules (<list>) — probably should be split     (exit 0)
// Exit 2: usage error.

const fs = require('node:fs');
const path = require('node:path');
const { storySections } = require('./proof-check');

const LABELS = ['Modules touched', 'Interface changes', 'New dependencies', 'Never-breaks at risk'];
const ASKED = ['Interface changes', 'New dependencies', 'Never-breaks at risk'];
const MAX_MODULES = 3;
const NONE = /^"?none"?\s*(\.|\(.*\))?\s*$/i;

// The value after "**<label>:**" at the start of a line, or null when the line is absent.
function lineValue(text, label) {
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = line.match(/^\*\*(.+?):\*\*(.*)$/);
    if (m && m[1].trim() === label) return m[2].trim();
  }
  return null;
}

// The map's rows: { name, agents[] } from the Architecture map table of a CONTEXT.md.
function parseMap(text) {
  const rows = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const name = (cells[0].match(/`([^`]+)`/) || [])[1];
    if (!name) continue;
    rows.push({ name, agents: [...cells[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]) });
  }
  return rows;
}

const bare = (s) => s.replace(/`/g, '').trim().replace(/^\//, '').toLowerCase();

// The modules a "Modules touched" value names: text in parentheses ignored, split on commas, a private
// agent counted with the skill whose row lists it.
function modulesOf(value, map) {
  let stripped = value;
  for (let prev = null; prev !== stripped;) {
    prev = stripped;
    stripped = stripped.replace(/\([^()]*\)/g, '');
  }
  const pieces = stripped.split(',').map((p) => p.replace(/`/g, '').trim()).filter(Boolean);
  if (pieces.length === 1 && NONE.test(pieces[0])) return [];
  const owner = new Map();
  for (const r of map || []) {
    owner.set(bare(r.name), r.name);
    for (const a of r.agents) owner.set(bare(a), r.name);
  }
  return [...new Set(pieces.map((p) => owner.get(bare(p)) || p))];
}

// Walks up from the plan's folder to the nearest parent CONTEXT.md, then falls back to the cwd's.
function findContext(planFile, given) {
  if (given) return given;
  let dir = path.dirname(path.resolve(planFile));
  for (;;) {
    const c = path.join(dir, 'CONTEXT.md');
    if (fs.existsSync(c)) return c;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const c = path.join(process.cwd(), 'CONTEXT.md');
  return fs.existsSync(c) ? c : null;
}

function checkSection(sid, text, map) {
  const problems = [];
  const notes = [];
  const values = {};
  for (const label of LABELS) {
    const v = lineValue(text, label);
    if (v === null) problems.push(`story ${sid}: "${label}" is missing`);
    else if (v === '') problems.push(`story ${sid}: "${label}" is blank — write the change or "none"`);
    else values[label] = v;
  }
  for (const label of ASKED) {
    if (label in values && !NONE.test(values[label])) notes.push(`ask: story ${sid}: ${label} — ${values[label]}`);
  }
  if ('Modules touched' in values) {
    const mods = modulesOf(values['Modules touched'], map);
    if (mods.length > MAX_MODULES) {
      notes.push(`split: story ${sid} touches ${mods.length} modules (${mods.join(', ')}) — probably should be split`);
    }
  }
  return { problems, notes };
}

function check(text, opts = {}) {
  const all = storySections(text);
  const sections = opts.story ? all.filter((s) => s.sid === opts.story) : all;
  if (!sections.length) {
    return { problems: [opts.story ? `no "## Story #${opts.story}" section` : 'no "## Story #<sid>" sections in the plan'], notes: [] };
  }
  const problems = [];
  const notes = [];
  for (const s of sections) {
    const r = checkSection(s.sid, s.text, opts.map);
    problems.push(...r.problems);
    notes.push(...r.notes);
  }
  return { problems, notes };
}

function main(argv) {
  const usage = () => {
    process.stderr.write('usage: module-lines.js check <plan.md> [--story <sid>] [--context <CONTEXT.md>]\n');
    process.exit(2);
  };
  if (argv[0] !== 'check' || !argv[1]) usage();
  const file = argv[1];
  let story = null;
  let context = null;
  for (let i = 2; i < argv.length; i += 2) {
    if (argv[i] === '--story' && argv[i + 1]) story = argv[i + 1].replace(/^#/, '');
    else if (argv[i] === '--context' && argv[i + 1]) context = argv[i + 1];
    else usage();
  }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch {
    process.stderr.write(`cannot read ${file}\n`);
    process.exit(2);
  }
  let map = null;
  const ctx = findContext(file, context);
  if (ctx) {
    try { map = parseMap(fs.readFileSync(ctx, 'utf8')); } catch {
      if (context) { process.stderr.write(`cannot read ${context}\n`); process.exit(2); }
      process.stderr.write(`warning: cannot read ${ctx}; counting comma pieces without the map\n`);
    }
  }
  const { problems, notes } = check(text, { story, map });
  const out = [...problems, ...notes];
  if (out.length) process.stdout.write(out.join('\n') + '\n');
  if (problems.length) process.exit(1);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { check, parseMap, modulesOf };
