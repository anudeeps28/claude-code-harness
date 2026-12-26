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
//   story <sid>: "Modules touched" names "<piece>", which is no module in the map — … (exit 1)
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
//
// A file named by plan text, the map's link column or a Modules touched line is read only when it lies
// inside --root; otherwise "outside work folder: <file>" is printed (check and interface: a problem, exit 1;
// front-doors: in place of the block) and nothing is read.
//
// Usage: node module-lines.js front-doors <plan.md> --story <sid> [--context <CONTEXT.md>] [--root <dir>]
//        node module-lines.js front-doors --files <path,...> [--context <CONTEXT.md>] [--root <dir>]
//        node module-lines.js front-doors --paths-file <file> [--context <CONTEXT.md>] [--root <dir>]
//   --paths-file <file>  the same as --files, the paths read one per line from the file (no quoting needed on a
//                      command line; the two may be given together).
//   --root <dir>       the work folder (default: the current directory); --context defaults to <root>/CONTEXT.md
//                      in the --files mode.
//   --files            for a fix with no single plan story (Rework, the Feature panel, Prove it): each changed path
//                      is mapped to its module (a path inside a module's folder, an agent's agents/<name>.md); a path in
//                      no module is printed as "no module: <path>". The rest of the output is the story mode's.
//   The builder's front doors (rules/modules.md, "What a builder is given"): prints "Map: <path>", then for
//   each module in the story's Modules touched, and each neighbour (the rows it depends on and the rows
//   whose Depends on names it), "### <module> (<Interface file>)" and that file's "## Interface" block
//   verbatim. A private agent is named on its own; its neighbours come from its owner skill's row. With no
//   map it prints "no architecture map: <path>" and only the touched modules it can find by path. Exit 0.
//
// Usage: node module-lines.js touched <plan.md> --story <sid> [--context <CONTEXT.md>] [--gaps <module,...>] -- <path>...
//        node module-lines.js touched <plan.md> --story <sid> [--context <CONTEXT.md>] [--gaps <module,...>] --paths-file <file>
//   --paths-file reads the paths one per line (no `--` needed); both forms may be given together.
//   The paths a build changed (since .tree-baseline). Each is mapped to its module as in front-doors --files;
//   prints "unlisted <module>: <path>" for each path whose module the story's Modules touched line does not
//   list, and exits 1. Each name in Modules touched lists only its own row: a private agent is not its owner
//   skill, and the skill does not list its agents. Paths in no module (rules/, docs/, ...) are never flagged.
//   --gaps <module,...>  the modules (as named in the map) a builder reported an "Interface gap:" for, from the
//   story's "## Interface gaps": the Interface file of such a module (a skill's SKILL.md, an agent's .md, a code
//   module's README.md) is not reported; its other paths, and every module not in the list, still are.
//   Only agents/<name>.md belongs to an agent; any other path under agents/ is in no module.
//   Without --context there is no map; it does not search for CONTEXT.md; an unreadable --context counts the
//   same. With no map it prints "no architecture map: <path>" per path and exits 0.
// Exit 2: usage error.
//
// Usage: node module-lines.js tests --paths-file <file> [--context <CONTEXT.md>] [--root <dir>] [--notes <file>]
//   The neighbour tests of a change: every existing test of every module it changed. The paths are mapped to
//   modules by the map; with no map a module is a top-level folder, or the folder one level inside src/, lib/,
//   apps/ or packages/. "Existing" means in HEAD of --root (the story's base: run it before the commit) and
//   still on disk; a changed test of a module that had tests there is listed too (a renamed one). A path that
//   is a folder stands for the files inside it (node_modules, dist, .git and symlinks left out).
//   --notes <file>     the project's notes file, for its "Module tests: <module> → <path or command>" lines
//                      (default: tasks/lessons.md and tasks/notes.md under --root)
//   Prints, one per line, exit 0:
//     <module>: <test file, or the command or path of its "Module tests:" line>
//     all: <why>       run the whole unit and integration suites: a changed module has no tests to be found,
//                      a changed file of code is in no module, or HEAD cannot be listed

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testsOf, isTestFile, namedAfter, namesOf } = require('./tests-of');
const { storySections } = require('./proof-check');

const LABELS = ['Modules touched', 'Interface changes', 'New dependencies', 'Never-breaks at risk'];
const ASKED = ['Interface changes', 'New dependencies', 'Never-breaks at risk'];
const MAX_MODULES = 3;
const NONE = /^"?none"?\s*(\.|\(.*\))?\s*$/i;

// A usage error: the message on stderr, exit 2.
function die(msg) {
  process.stderr.write(msg + '\n');
  process.exit(2);
}

// The real path of `file`: of the file itself, or of its nearest existing parent with the missing tail added back.
// A symlink anywhere on the way is followed, so a link cannot make an outside file look inside.
function realPathOf(file) {
  const parent = path.dirname(file);
  try { return fs.realpathSync(file); } catch { /* missing, or a dangling link: look at the parent */ }
  return parent === file ? file : path.join(realPathOf(parent), path.basename(file));
}

const isInside = (base, target) => {
  const rel = path.relative(base, target);
  return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
};

// The path of `file` inside `root`, or null when it lies outside (a ".." climb, an absolute path elsewhere, or a
// symlink whose real path is elsewhere). Every file named by plan text, the map or a Modules touched line is read
// through this. Both sides are resolved to real paths (on macOS /var is itself a link to /private/var).
function insideRoot(root, file) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, file);
  return isInside(base, resolved) && isInside(realPathOf(base), realPathOf(resolved)) ? resolved : null;
}

const outsideLine = (file) => `outside work folder: ${file}`;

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

// An app map row (rules/app-modules.md: Module | Owns | May depend on | Way in), read by column name so an
// extra column never shifts the cells: the name as written, backticks or italics stripped; the Interface
// file is the README.md in the way in's folder.
function appRow(cells, cols) {
  const plain = (c) => (c || '').replace(/`/g, '').trim().replace(/^[*_]+|[*_]+$/g, '').trim();
  const name = plain(cells[cols.module]);
  if (!name || /^-+$/.test(name)) return null;
  const deps = (cells[cols.deps] || '').split(',').map(plain).filter((d) => d && d !== '—');
  const way = (cells[cols.way] || '').replace(/[`*]/g, '').trim();
  const folder = !way || way === '—' ? null : way.endsWith('/') ? way.replace(/\/+$/, '') : path.posix.dirname(way);
  const file = folder && folder !== '.' ? `${folder}/README.md` : null;
  return { name, agents: [], deps, file };
}

// The column indexes of an app map's header row, or null when the row is not one.
function appColumns(cells) {
  const cols = { module: cells.indexOf('Module'), deps: cells.indexOf('May depend on'), way: cells.indexOf('Way in') };
  return cols.module === 0 && cols.deps > 0 && cols.way > 0 ? cols : null;
}

// The map's rows: { name, agents[], deps[], file } from the Architecture map table of a CONTEXT.md: the
// harness's six-column map (rules/modules.md), or an app's four-column one (rules/app-modules.md).
function parseMap(text) {
  const rows = [];
  let app = null;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (!line.startsWith('|')) { app = null; continue; }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const header = appColumns(cells);
    if (header) { app = header; continue; }
    if (app) {
      const row = appRow(cells, app);
      if (row) rows.push(row);
      continue;
    }
    if (cells.length < 4) continue;
    const name = (cells[0].match(/`([^`]+)`/) || [])[1];
    if (!name) continue;
    const deps = (cells[4] || '').split(',').map((d) => d.replace(/`/g, '').trim()).filter((d) => d && d !== '—');
    const file = ((cells[5] || '').match(/\]\(([^)#]+)/) || [])[1] || null;
    rows.push({ name, agents: [...cells[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]), deps, file });
  }
  return rows;
}

const bare = (s) => s.replace(/`/g, '').trim().replace(/^\//, '').toLowerCase();

// The modules a "Modules touched" value names: text in parentheses ignored, split on commas or semicolons,
// a private agent counted with the skill whose row lists it.
function piecesOf(value) {
  let stripped = value;
  for (let prev = null; prev !== stripped;) {
    prev = stripped;
    stripped = stripped.replace(/\([^()]*\)/g, '');
  }
  const pieces = stripped.split(/[,;]/).map((p) => p.replace(/`/g, '').trim()).filter(Boolean);
  return pieces.length === 1 && NONE.test(pieces[0]) ? [] : pieces;
}

function modulesOf(value, map) {
  const pieces = piecesOf(value);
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
  const where = insideRoot(root, file);
  let text;
  try { text = fs.readFileSync(where, 'utf8'); } catch { return null; }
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
    if (!insideRoot(ctx.root, e.file)) {
      problems.push(outsideLine(e.file));
      continue;
    }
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
    if (map && map.length) {
      const known = new Set(map.flatMap((r) => [bare(r.name), ...r.agents.map(bare)]));
      for (const piece of piecesOf(values['Modules touched'])) {
        if (!known.has(bare(piece))) {
          problems.push(
            `story ${sid}: "Modules touched" names "${piece}", which is no module in the map — ` +
            'list modules only, comma-separated; leave files of no module out (they are never flagged) ' +
            'or put them in parentheses after a module; with no module at all write none (…)',
          );
        }
      }
    }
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
  const section = findSection(text, opts.story);
  if (!section) return [`no "## Story #${opts.story}" section`];
  const root = opts.root || process.cwd();
  const problems = [];
  if (!changesInterface(lineValue(section.text, 'Interface changes'))) return problems;
  const entries = interfaceEntries(section.text);
  if (!entries.length) return [noEntries(opts.story)];
  for (const e of entries) {
    if (!insideRoot(root, e.file)) {
      problems.push(outsideLine(e.file));
      continue;
    }
    const lines = interfaceLines(root, e.file);
    const after = e.after === null ? '' : e.after;
    const holdsAfter = Boolean(lines) && after !== '' && lines.includes(after);
    const holdsBefore = Boolean(lines) && e.before && e.before !== after && lines.includes(e.before);
    if (!holdsAfter || holdsBefore) problems.push(`story ${opts.story}: ${e.file} ${e.part} does not match the approved After`);
  }
  return problems;
}

// The "## Interface" block of a file (heading to the next "## " heading or "---" rule), verbatim; null if unreadable
// or absent.
function interfaceBlock(root, file) {
  const where = insideRoot(root, file);
  let text;
  try { text = fs.readFileSync(where, 'utf8'); } catch { return null; }
  const out = [];
  let inBlock = false;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (inBlock && (/^## /.test(line) || /^---\s*$/.test(line))) break;
    if (/^## Interface\s*$/.test(line)) inBlock = true;
    if (inBlock) out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.length ? out.join('\n') : null;
}

// Where a touched module's Interface lives when the map does not say: a skill by its name, an agent by
// its file, a code module by its README.
function guessFile(root, name) {
  const n = name.replace(/^\//, '');
  const candidates = name.startsWith('/') ? [`skills/${n}/SKILL.md`] : [`agents/${n}.md`, `${n}/README.md`, `skills/${n}/SKILL.md`];
  return candidates.find((c) => insideRoot(root, c) && fs.existsSync(insideRoot(root, c))) || candidates[0];
}

// The modules to print: each touched module, then its neighbours, once each, in order. `map` may be null.
function frontDoorModules(touched, map, root) {
  const rows = map || [];
  const byName = new Map(rows.map((r) => [bare(r.name), r]));
  const ownerOf = new Map();
  for (const r of rows) for (const a of r.agents) ownerOf.set(bare(a), r);
  const seen = new Set();
  const out = [];
  const add = (name, file) => {
    if (seen.has(bare(name))) return;
    seen.add(bare(name));
    out.push({ name, file: file || guessFile(root, name) });
  };
  const rowOf = (name) => byName.get(bare(name)) || ownerOf.get(bare(name)) || null;
  for (const t of touched) {
    const own = byName.get(bare(t));
    add(own ? own.name : t, own ? own.file : ownerOf.has(bare(t)) ? `agents/${bare(t)}.md` : null);
  }
  for (const t of touched) {
    const row = rowOf(t);
    if (!row) continue;
    for (const d of row.deps) {
      const r = byName.get(bare(d));
      add(r ? r.name : d, r ? r.file : null);
    }
    for (const r of rows) if (r.deps.some((d) => bare(d) === bare(row.name))) add(r.name, r.file);
  }
  return out;
}

// Prints the Map line, any extra lines, then the doors of `touched` and its neighbours. `map` may be null.
function printDoors(touched, ctx, map, root, extra = []) {
  const lines = [map ? `Map: ${ctx}` : `no architecture map: ${ctx}`, ...extra];
  for (const m of frontDoorModules(touched, map, root)) {
    const body = insideRoot(root, m.file)
      ? interfaceBlock(root, m.file) || `(no ## Interface block found in ${m.file})`
      : outsideLine(m.file);
    lines.push('', `### ${m.name} (${m.file})`, body);
  }
  process.stdout.write(lines.join('\n') + '\n');
}

// The "## Story #<sid>" section of a plan, or undefined.
function findSection(text, sid) {
  return storySections(text).find((s) => s.sid === sid);
}

// The same, as a usage error (exit 2) when the plan has no such section.
function storySection(text, sid) {
  const found = findSection(text, sid);
  return found || die(`no "## Story #${sid}" section`);
}

function readMap(ctx) {
  try { return parseMap(fs.readFileSync(ctx, 'utf8')); } catch { return null; }
}

function mainFrontDoors(argv) {
  const usageText = 'usage: module-lines.js front-doors <plan.md> --story <sid> | --files <path,...> | --paths-file <file> [--context <CONTEXT.md>] [--root <dir>]';
  if (argv[1] === '--files' || argv[1] === '--paths-file') return mainFrontDoorsFiles(argv, usageText);
  const { file, text, flags, usage } = readArgs(argv, ['story', 'context', 'root'], usageText);
  if (!flags.story) usage();
  const section = storySection(text, flags.story);
  const root = flags.root || process.cwd();
  const ctx = flags.context || findContext(file, null) || path.join(root, 'CONTEXT.md');
  const value = lineValue(section.text, 'Modules touched') || '';
  printDoors(piecesOf(value), ctx, readMap(ctx), root);
}

// The module a changed file belongs to: a path inside a module's folder (the folder of its Interface file),
// or an agent's agents/<name>.md. Null when it is in no module. With no map, skills/<n>/ and agents/<n>.md.
// Any other path under agents/ is in no module: an agent row's Interface file sits in agents/, which is
// never a module folder.
function moduleOfFile(file, map) {
  const f = path.posix.normalize(file.replace(/\\/g, '/'));
  const agent = f.match(/^agents\/([^/]+)\.md$/);
  if (agent) return agent[1];
  if (f.startsWith('agents/')) return null;
  if (map) {
    const row = map.find((r) => r.file && !/^agents\/[^/]+$/.test(r.file) && path.posix.dirname(r.file) !== '.' && f.startsWith(path.posix.dirname(r.file) + '/'));
    return row ? row.name : null;
  }
  const skill = f.match(/^skills\/([^/]+)\//);
  return skill ? `/${skill[1]}` : null;
}

const TOUCHED_USAGE = 'usage: module-lines.js touched <plan.md> --story <sid> [--context <CONTEXT.md>] [--gaps <module,...>] (-- <path>... | --paths-file <file>)';

// A module's exact name in the map: the `/` of a skill stays, so a skill `/foo` and an agent `foo` differ.
const exactName = (s) => s.replace(/`/g, '').trim().toLowerCase();

// Whether `file` is the Interface file of module `name`: an agent's own .md, or the file the map's row links.
function isInterfaceFile(file, name, map) {
  const f = path.posix.normalize(file.replace(/\\/g, '/'));
  if (f === `agents/${bare(name)}.md`) return true;
  const row = map.find((r) => bare(r.name) === bare(name));
  return Boolean(row && row.file && path.posix.normalize(row.file) === f);
}

// One path per line, as the file holds them (a path with spaces or shell characters stays one path).
function readPathsFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return die(`cannot read ${file}`); }
  return text.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
}

function touchedArgs(argv, usageText) {
  const dd = argv.indexOf('--');
  const head = dd < 0 ? argv : argv.slice(0, dd);
  const { file, text, flags, usage } = readArgs(head, ['story', 'context', 'paths-file', 'gaps'], usageText);
  if (!flags.story || (dd < 0 && !flags['paths-file'])) usage();
  const listed = flags['paths-file'] ? readPathsFile(flags['paths-file']) : [];
  return { file, text, flags, paths: [...listed, ...(dd < 0 ? [] : argv.slice(dd + 1))] };
}

function mainTouched(argv) {
  const { text, flags, paths } = touchedArgs(argv, TOUCHED_USAGE);
  const section = storySection(text, flags.story);
  const map = flags.context ? readMap(flags.context) : null;
  if (!map) {
    process.stdout.write(paths.map((p) => `no architecture map: ${p}`).join('\n') + (paths.length ? '\n' : ''));
    return;
  }
  // Each name in Modules touched lists its own row only; the owner merge is for the split count and front doors.
  const listed = new Set(piecesOf(lineValue(section.text, 'Modules touched') || '').map(bare));
  const gaps = new Set((flags.gaps || '').split(',').map(exactName).filter(Boolean));
  const out = [];
  for (const p of paths) {
    const m = moduleOfFile(p, map);
    if (m && gaps.has(exactName(m)) && isInterfaceFile(p, m, map)) continue;
    if (m && !listed.has(bare(m))) out.push(`unlisted ${m}: ${p}`);
  }
  if (out.length) {
    process.stdout.write(out.join('\n') + '\n');
    process.exitCode = 1;
  }
}

function mainFrontDoorsFiles(argv, usageText) {
  const flags = parseFlags(argv, 1, ['files', 'paths-file', 'context', 'root'], usageText);
  if (!flags.files && !flags['paths-file']) die(usageText);
  const root = flags.root || process.cwd();
  const ctx = flags.context || path.join(root, 'CONTEXT.md');
  const map = readMap(ctx);
  const files = [
    ...(flags.files || '').split(',').map((f) => f.trim()).filter(Boolean),
    ...(flags['paths-file'] ? readPathsFile(flags['paths-file']) : []),
  ];
  const touched = [];
  const unmapped = [];
  for (const f of files) {
    const m = moduleOfFile(f, map);
    if (m) touched.push(m); else unmapped.push(`no module: ${f}`);
  }
  printDoors([...new Set(touched)], ctx, map, root, unmapped);
}

// A changed file that is a document, not code: it needs no test run when it is in no module.
const BUILD_INPUT = /(^|\/)(((requirements|constraints)[^/]*|CMakeLists)\.txt|requirements\/.*\.txt)$/i;
const DOCUMENT = /\.(md|markdown|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|pdf)$|(^|\/)(LICENSE|NOTICE|CODEOWNERS|\.gitignore|\.gitattributes|\.editorconfig)$|^docs\/(.*\.html|(?!(.*\/)?dist\/$)(.*\/)?)$/i;

// The module (name and folder) of a changed file, from the map when there is one; null when it is in none.
function testModuleOf(file, map) {
  if (map) {
    const name = moduleOfFile(file, map);
    if (!name) return null;
    const row = map.find((r) => r.name === name);
    const isAgent = /^agents\/[^/]+\.md$/.test(file);
    return { name, folder: isAgent || !row || !row.file ? 'agents' : path.posix.dirname(row.file) };
  }
  const nested = file.match(/^((?:src|lib|apps|packages)\/([^/]+))\//);
  if (nested) return { name: nested[2], folder: nested[1] };
  const top = file.match(/^([^/]+)\//);
  const notAModule = ['src', 'lib', 'apps', 'packages', 'docs', 'test', 'tests', '__tests__', 'spec'];
  return top && !notAModule.includes(top[1]) ? { name: top[1], folder: top[1] } : null;
}

// The module a changed test file outside every module folder tests, by its name; null when none is named so.
function moduleNamedBy(file, map, files) {
  if (!isTestFile(file)) return null;
  if (file.startsWith('agents/__tests__/')) return { name: 'agents', folder: 'agents' };
  const known = (map ? map.map((r) => r.file) : files)
    .map((f) => f && testModuleOf(f, map))
    .filter(Boolean);
  const names = namedAfter(file);
  return known.find((m) => namesOf(m).some((n) => names.includes(n))) || null;
}

// The changed modules (once each) and the reasons to run everything.
// A path as the paths file may give it (quoted, or with "\\"), as git lists it.
const asListed = (raw) => path.posix.normalize(raw.replace(/^"(.*)"$/, '$1').replace(/\\/g, '/'));

const NOT_WALKED = new Set(['node_modules', 'dist', '.git']);

// The files inside a folder, at any depth. No symlink and no folder of NOT_WALKED is followed; a `dist` folder
// is listed as itself ("x/dist/"), so built output is still seen as a change.
function filesInside(root, folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true })
    .filter((e) => !e.isSymbolicLink())
    .flatMap((e) => {
      const inner = path.posix.join(folder, e.name);
      if (!e.isDirectory()) return [inner];
      if (e.name === 'dist') return [`${inner}/`];
      return NOT_WALKED.has(e.name) ? [] : filesInside(root, inner);
    });
}

// A given path that is a folder on disk, replaced by the files inside it: git status shows a new folder as one
// line. A path that is no folder (a deleted file too), a folder of NOT_WALKED and one with no files to list stay
// as given, a trailing "/" included (it tells a folder from a file), so the change is still seen.
function filesUnder(root, given) {
  const folder = given.replace(/\/$/, '');
  let stat;
  try { stat = fs.lstatSync(path.join(root, folder)); } catch { return [given]; }
  if (!stat.isDirectory() || NOT_WALKED.has(path.posix.basename(folder))) return [given];
  const found = filesInside(root, folder);
  return found.length ? found : [given];
}

function changedModules(paths, map, files) {
  const modules = new Map();
  const reasons = [];
  for (const file of paths) {
    const module = testModuleOf(file, map) || moduleNamedBy(file, map, files);
    if (module) modules.set(`${module.folder}\n${module.name}`, module);
    else if (BUILD_INPUT.test(file) || !DOCUMENT.test(file)) reasons.push(`all: ${file} is code in no module`);
  }
  return { modules: [...modules.values()], reasons };
}

// The lines of each changed module. Whether it has tests is told from HEAD, so a test the change itself adds
// never stands in for none; what is listed is what is on disk now, a renamed test under its new name.
function neighbourLines(modules, head, paths, root, notes) {
  const onDisk = (file) => fs.existsSync(path.join(root, file));
  const current = [...new Set([...head, ...paths])].filter(onDisk);
  return modules.flatMap((module) => {
    const before = testsOf([module], head, notes);
    return before[0].startsWith('all: ') ? before : testsOf([module], current, notes);
  });
}

// The files of HEAD under `root`, or null when they cannot be listed.
function headFiles(root) {
  const r = spawnSync('git', ['-C', root, 'ls-tree', '-r', '-z', '--name-only', 'HEAD'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}

function readNotes(root, given) {
  if (given) {
    try { return fs.readFileSync(given, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? '' : die(`cannot read ${given}`); }
  }
  return ['lessons.md', 'notes.md'].map((name) => {
    try { return fs.readFileSync(path.join(root, 'tasks', name), 'utf8'); } catch { return ''; }
  }).join('\n');
}

const TESTS_USAGE = 'usage: module-lines.js tests --paths-file <file> [--context <CONTEXT.md>] [--root <dir>] [--notes <file>]';

function mainTests(argv) {
  const flags = parseFlags(argv, 1, ['paths-file', 'context', 'root', 'notes'], TESTS_USAGE);
  if (!flags['paths-file']) die(TESTS_USAGE);
  const root = flags.root || process.cwd();
  const paths = readPathsFile(flags['paths-file']).flatMap((p) => filesUnder(root, asListed(p)));
  const rows = readMap(flags.context || path.join(root, 'CONTEXT.md'));
  const map = rows && rows.length ? rows : null;
  const files = headFiles(root);
  let lines = [`all: cannot list the files of HEAD in ${root}`];
  if (files) {
    const { modules, reasons } = changedModules(paths, map, files);
    lines = [...neighbourLines(modules, files, paths, root, readNotes(root, flags.notes)), ...reasons];
  }
  if (lines.length) process.stdout.write([...new Set(lines)].join('\n') + '\n');
}

// The "--name value" pairs of argv from index `from`: each name must be in `allowed` and carry a value
// (a leading "#" is stripped from --story). A bad argument is a usage error (exit 2).
function parseFlags(argv, from, allowed, usageText) {
  const flags = {};
  for (let i = from; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !allowed.includes(name) || !argv[i + 1]) die(usageText);
    flags[name] = name === 'story' ? argv[i + 1].replace(/^#/, '') : argv[i + 1];
  }
  return flags;
}

// Reads "<command> <plan.md> [flags]" into { file, text, flags, usage }; `usage()` is the usage error.
function readArgs(argv, allowed, usageText) {
  const usage = () => die(usageText);
  if (!argv[1]) usage();
  const flags = parseFlags(argv, 2, allowed, usageText);
  let text;
  try { text = fs.readFileSync(argv[1], 'utf8'); } catch { die(`cannot read ${argv[1]}`); }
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

const CHECK_USAGE = 'usage: module-lines.js check <plan.md> [--story <sid>] [--context <CONTEXT.md>] [--root <dir>]';

function mainCheck(argv) {
  const { file, text, flags } = readArgs(argv, ['story', 'context', 'root'], CHECK_USAGE);
  const { story = null, context = null, root = null } = flags;
  let map = null;
  const ctx = findContext(file, context);
  if (ctx) {
    try { map = parseMap(fs.readFileSync(ctx, 'utf8')); } catch {
      if (context) die(`cannot read ${context}`);
      process.stderr.write(`warning: cannot read ${ctx}; counting comma pieces without the map\n`);
    }
  }
  const { problems, notes } = check(text, { story, map, root });
  const out = [...problems, ...notes];
  if (out.length) process.stdout.write(out.join('\n') + '\n');
  if (problems.length) process.exit(1);
}

const COMMANDS = { check: mainCheck, interface: mainInterface, 'front-doors': mainFrontDoors, touched: mainTouched, tests: mainTests };

function main(argv) {
  const run = Object.hasOwn(COMMANDS, argv[0]) ? COMMANDS[argv[0]] : null;
  if (!run) die(CHECK_USAGE);
  return run(argv);
}

module.exports = { testsOf };

if (require.main === module) main(process.argv.slice(2));
