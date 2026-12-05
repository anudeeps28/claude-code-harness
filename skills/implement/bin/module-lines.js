#!/usr/bin/env node
// module-lines.js — checks that every "## Story #<sid>" section of a plan carries the four module
// lines (rules/modules.md, "The plan names the modules"), none blank, and says what the plan gate must
// show: each non-"none" Interface changes, New dependencies and Never-breaks at risk line, and a story
// that touches more than three modules.
//
// A non-"none" Interface changes line also needs an "**Interface before → after:**" part: one entry per
// changed part ("- <module> — <file> — <part>" with "  - Before:" and "  - After:" lines). Each Before must
// be a whole line of that file's "## Interface" block in the work folder, or an earlier section's After for
// the same file and part.
//
// Usage: node module-lines.js check <plan.md> [--story <sid>] [--context <CONTEXT.md>] [--root <dir>]
//   --story <sid>      check only that story's section; a missing section is a problem
//   --context <file>   the architecture map (default: the CONTEXT.md found above the plan, else the cwd's)
//   --root <dir>       the work folder the Before lines are read from (default: the cwd)
//
// Run it at plan time, before any Interface edit lands: a Before is checked against the Interface block
// as it is now (or the earlier story's After), so re-running it after a story is built reports that
// story's Before as not current.
//
// Prints, one per line:
//   story <sid>: "<label>" is missing | is blank — write the change or "none"      (exit 1)
//   story <sid>: "Interface changes" is not "none" but there is no "Interface before → after"   (exit 1)
//   story <sid>: Before for <file> <part> is not its current Interface line                 (exit 1)
//   ask: story <sid>: <label> — <value>                                            (exit 0)
//   ask: story <sid>: Interface change — <module> <part>                           (exit 0)
//   split: story <sid> touches <n> modules (<list>) — probably should be split     (exit 0)
//
// Usage: node module-lines.js interface <plan.md> --story <sid> [--root <dir>]
//   After the approved Interface edit is written (and again after the code step and every fix): for each
//   Before → After entry of that story, the file's "## Interface" block must hold the After line and no
//   longer the Before line. Only the block is read, never the body. A story with Interface changes "none"
//   prints nothing and exits 0.
//   story <sid>: <file> <part> does not match the approved After                    (exit 1)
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

// The entries of a section's "**Interface before → after:**" part: { module, file, part, before, after }.
function interfaceEntries(text) {
  const entries = [];
  let inPart = false;
  let fenced = false;
  let cur = null;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (/^\*\*Interface before → after:\*\*/.test(line)) { inPart = true; continue; }
    if (!inPart) continue;
    if (/^\*\*.+?:\*\*/.test(line) || /^#{1,6} /.test(line)) break;
    const head = line.match(/^- (.+?) — (.+?) — (.+?)\s*$/);
    const side = line.match(/^\s+- (Before|After): ?(.*)$/);
    if (head) { cur = { module: head[1].trim(), file: head[2].replace(/`/g, '').trim(), part: head[3].replace(/`/g, '').trim(), before: null, after: null }; entries.push(cur); }
    else if (side && cur) cur[side[1].toLowerCase()] = side[2].trim();
  }
  return entries;
}

// The lines of a file's "## Interface" block (up to the next "## " heading), trimmed; null if unreadable.
function interfaceLines(root, file) {
  let text;
  try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { return null; }
  const out = [];
  let inBlock = false;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^## /.test(line)) { inBlock = /^## Interface\s*$/.test(line); continue; }
    if (inBlock && line.trim()) out.push(line.trim());
  }
  return out;
}

// Whether an "Interface changes" value (undefined or null when the line is absent) names a change.
const changesInterface = (value) => typeof value === 'string' && !NONE.test(value);

const noEntries = (sid) => `story ${sid}: "Interface changes" is not "none" but there is no "Interface before → after"`;

// The key of one changed part of one file, shared by every place that chains Befores to Afters.
const afterKey = (e) => `${e.file}\n${e.part}`;

// Whether Before is the line the story may start from: the earlier After for that file and part when
// there is one, else a line of the file's Interface block that starts with "**<part>:**".
function beforeIsCurrent(e, ctx) {
  const before = e.before === null ? '' : e.before;
  if (before === '') return false;
  if (ctx.afters.has(afterKey(e))) return ctx.afters.get(afterKey(e)) === before;
  const current = interfaceLines(ctx.root, e.file);
  return Boolean(current) && current.some((l) => l === before && l.startsWith(`**${e.part}:**`));
}

// Checks a section's Interface before → after entries; returns the problems, the ask lines and the
// Afters it adds (the caller merges them, so a later section chains to them).
function checkInterface(sid, text, ctx) {
  const problems = [];
  const notes = [];
  const afters = new Map();
  const entries = interfaceEntries(text);
  if (!entries.length) {
    problems.push(noEntries(sid));
  }
  for (const e of entries) {
    if (!beforeIsCurrent(e, ctx)) problems.push(`story ${sid}: Before for ${e.file} ${e.part} is not its current Interface line`);
    if (e.after === null || e.after === '') problems.push(`story ${sid}: After for ${e.file} ${e.part} is missing`);
    else afters.set(afterKey(e), e.after);
    notes.push(`ask: story ${sid}: Interface change — ${e.module} ${e.part}`);
  }
  return { problems, notes, afters };
}

function checkSection(sid, text, map, ctx) {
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
  let afters = new Map();
  if (changesInterface(values['Interface changes'])) {
    const r = checkInterface(sid, text, ctx);
    problems.push(...r.problems);
    notes.push(...r.notes);
    afters = r.afters;
  }
  return { problems, notes, afters };
}

function check(text, opts = {}) {
  const all = storySections(text);
  const sections = opts.story ? all.filter((s) => s.sid === opts.story) : all;
  if (!sections.length) {
    return { problems: [opts.story ? `no "## Story #${opts.story}" section` : 'no "## Story #<sid>" sections in the plan'], notes: [] };
  }
  const problems = [];
  const notes = [];
  // Afters of the sections before this one count as current, so a plan can chain its stories. With
  // --story, the earlier sections still feed it.
  const ctx = { root: opts.root || process.cwd(), afters: new Map() };
  for (const s of all) {
    if (opts.story && s.sid !== opts.story) {
      for (const e of interfaceEntries(s.text)) if (e.after) ctx.afters.set(afterKey(e), e.after);
      continue;
    }
    const r = checkSection(s.sid, s.text, opts.map, ctx);
    problems.push(...r.problems);
    notes.push(...r.notes);
    for (const [k, v] of r.afters) ctx.afters.set(k, v);
  }
  return { problems, notes };
}

// Checks that the work folder holds each approved After of one story; returns the problems.
function checkApproved(text, opts = {}) {
  const sections = storySections(text).filter((s) => s.sid === opts.story);
  if (!sections.length) return [`no "## Story #${opts.story}" section`];
  const root = opts.root || process.cwd();
  const problems = [];
  if (!changesInterface(lineValue(sections[0].text, 'Interface changes'))) return problems;
  const entries = interfaceEntries(sections[0].text);
  if (!entries.length) return [noEntries(opts.story)];
  for (const e of entries) {
    const lines = interfaceLines(root, e.file);
    const after = e.after === null ? '' : e.after;
    const holdsAfter = Boolean(lines) && after !== '' && lines.includes(after);
    const holdsBefore = Boolean(lines) && e.before && e.before !== after && lines.includes(e.before);
    if (!holdsAfter || holdsBefore) problems.push(`story ${opts.story}: ${e.file} ${e.part} does not match the approved After`);
  }
  return problems;
}

// Reads "<command> <plan.md> [flags]" into { file, text, flags }; flags maps each name in `allowed` to its
// value (a leading "#" is stripped from --story). A bad argument is a usage error (exit 2).
function readArgs(argv, allowed, usageText) {
  const usage = () => {
    process.stderr.write(usageText + '\n');
    process.exit(2);
  };
  if (!argv[1]) usage();
  const flags = {};
  for (let i = 2; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '');
    if (argv[i].startsWith('--') && allowed.includes(name) && argv[i + 1]) flags[name] = name === 'story' ? argv[i + 1].replace(/^#/, '') : argv[i + 1];
    else usage();
  }
  let text;
  try { text = fs.readFileSync(argv[1], 'utf8'); } catch {
    process.stderr.write(`cannot read ${argv[1]}\n`);
    process.exit(2);
  }
  return { file: argv[1], text, flags, usage };
}

function mainInterface(argv) {
  const { text, flags, usage } = readArgs(argv, ['story', 'root'], 'usage: module-lines.js interface <plan.md> --story <sid> [--root <dir>]');
  if (!flags.story) usage();
  const problems = checkApproved(text, { story: flags.story, root: flags.root });
  if (problems.length) {
    process.stdout.write(problems.join('\n') + '\n');
    process.exit(1);
  }
}

function main(argv) {
  if (argv[0] === 'interface') return mainInterface(argv);
  const usageText = 'usage: module-lines.js check <plan.md> [--story <sid>] [--context <CONTEXT.md>] [--root <dir>]';
  if (argv[0] !== 'check') { process.stderr.write(usageText + '\n'); process.exit(2); }
  const { file, text, flags } = readArgs(argv, ['story', 'context', 'root'], usageText);
  const { story = null, context = null, root = null } = flags;
  let map = null;
  const ctx = findContext(file, context);
  if (ctx) {
    try { map = parseMap(fs.readFileSync(ctx, 'utf8')); } catch {
      if (context) { process.stderr.write(`cannot read ${context}\n`); process.exit(2); }
      process.stderr.write(`warning: cannot read ${ctx}; counting comma pieces without the map\n`);
    }
  }
  const { problems, notes } = check(text, { story, map, root });
  const out = [...problems, ...notes];
  if (out.length) process.stdout.write(out.join('\n') + '\n');
  if (problems.length) process.exit(1);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { check, checkApproved, parseMap, modulesOf };
